"""Odoo 18 retail pilot. No queue access grants for ordinary users."""
import logging
import time
import os
import json
import uuid
import requests
from odoo import api, fields, models, http
from odoo.http import request
from odoo.exceptions import UserError
from .protocol import encode, validate, receipt
from .posting import attributes, post_sale, SessionUnavailable, InvalidSale

_logger = logging.getLogger(__name__)


def role():
    return os.getenv('POS_SYNC_ROLE', 'off')


class Shift(models.Model):
    _inherit = 'pos.session'
    pilot_shift = fields.Char(copy=False, default=lambda self: str(uuid.uuid4()), readonly=True)
    sync_source_shift = fields.Char(copy=False, readonly=True)
    _sql_constraints = [
        ('sync_shift_unique', 'unique(sync_source_shift)', 'Shift already imported.'),
    ]


class Queue(models.Model):
    _name = 'pos.sync.stage'
    _description = 'POS sync staging'
    _order = 'id'

    origin = fields.Char(required=True)
    event = fields.Char(required=True)
    sale = fields.Char(required=True)
    payload = fields.Text(required=True)
    order_id = fields.Many2one('pos.order', readonly=True, ondelete='restrict')
    remote_order_id = fields.Integer(readonly=True)
    message = fields.Char(readonly=True)
    state = fields.Selection([(v,v) for v in ('pending','received','sent','review')], required=True)
    _sql_constraints = [
        ('event_unique','unique(event)','Event already recorded'),
        ('sale_unique','unique(sale)','Sale already recorded'),
    ]

    @api.model
    def _cron_upload(self):
        if role() == 'till':
            self._run_once()

    @api.model
    def _run_once(self, preview=False):
        if role() != 'till':
            raise UserError('Till only')
        base = os.environ['POS_SYNC_URL'].rstrip('/')
        if not base.startswith('https://'):
            raise UserError('Use HTTPS')
        with open('/run/secrets/pos_sync_key', encoding='utf8') as f:
            token = f.read().strip()
        headers = {'Authorization': 'Bearer ' + token}
        def send(method, path, **kwargs):
            res = requests.request(method, base + '/api/sync/v1/' + path,
                                   headers=headers, timeout=(3,8), allow_redirects=False, **kwargs)
            if res.status_code != 200:
                raise UserError('Sync HTTP %s' % res.status_code)
            return res.json()
        if preview:
            catalog = send('GET','bootstrap')
            self.env['ir.config_parameter'].sudo().set_param('pos_sync.preview', encode(catalog))
            return len(catalog['products'])
        sent = 0
        start = time.monotonic()
        rows = self.sudo().search([('state','=','pending'),
                                  ('origin','=',os.environ['POS_SYNC_CONFIG'])], limit=10)
        info = None
        for row in rows:
            if time.monotonic() - start > 30:
                break
            try:
                payload = json.loads(row.payload)
                if payload['v'] == 3 and info is None:
                    info = send('GET','bootstrap')
                    if not isinstance(info, dict) or info.get('protocol') != 3:
                        raise UserError('Waiting for central POS Sync upgrade to 18.0.4.0.0')
                if 'pos_reference' in payload and not (info and info.get('pos_reference') is True):
                    raise UserError('Waiting for central POS Sync upgrade to 18.0.5.0.0')
                result = send('POST','push',json=payload)
                if not isinstance(result, dict) or result.get('event') != row.event:
                    raise UserError('Receipt mismatch')
                status = result.get('status')
                if status in ('posted','duplicate') and type(result.get('order_id')) is int and result['order_id'] > 0:
                    row.write(dict(state='sent', remote_order_id=result['order_id'], message=False))
                    sent += 1
                elif status in ('conflict','review'):
                    row.write(dict(state='review', message=result.get('reason') or status))
                else:
                    raise UserError('Central session unavailable or receipt incomplete')
            except (requests.RequestException, ValueError, UserError) as exc:
                row.message = str(exc) if isinstance(exc, UserError) else 'Transport or response error'
                _logger.warning('POS sync pending for queue row %s: %s', row.id, row.message)
                break
        return sent

    @api.model
    def _receive(self, device, obj, payload):
        old = self.search(['|', ('event', '=', obj['event']),
                           ('sale', '=', obj['order'])], limit=1)
        if old:
            if old.origin != device['code'] or receipt(old.payload, payload) != 'duplicate':
                return dict(status='conflict')
            if not old.order_id:
                return dict(status='review', reason='Legacy staging row needs reconciliation')
            if old.order_id.state not in ('paid', 'done', 'invoiced'):
                return dict(status='review', reason='Central order no longer paid')
            return dict(status='duplicate', order_id=old.order_id.id)
        try:
            with self.env.cr.savepoint():
                row = self.create(dict(origin=device['code'], event=obj['event'],
                                       sale=obj['order'], payload=payload, state='received'))
                order = post_sale(self.with_context(lang='en_US').env, device, obj)
                row.order_id = order
        except SessionUnavailable:
            return dict(status='retry')
        except InvalidSale as exc:
            return dict(status='review', reason=str(exc))
        return dict(status='posted', order_id=order.id)


class Order(models.Model):
    _inherit = 'pos.order'

    @api.model
    def sync_from_ui(self, orders):
        result = super().sync_from_ui(orders)
        if role() != 'till':
            return result
        queue = self.env['pos.sync.stage'].sudo()
        keys = [x.get('uuid') for x in orders if x.get('uuid')]
        config = int(os.environ['POS_SYNC_CONFIG'])
        for o in self.search([('uuid','in',keys),('config_id','=',config),
                              ('state','in',['paid','done','invoiced'])]):
            if queue.search_count([('sale','=',o.uuid)]):
                continue
            o._queue_sale()
        return result

    def _queue_sale(self, previous=None):
        self.ensure_one()
        o = self.with_context(lang='en_US')
        queue = self.env['pos.sync.stage'].sudo()
        config = o.config_id.id
        if previous and (previous.state != 'review' or previous.message != 'Unsupported sale'
                         or previous.order_id.id != o.id or previous.sale != o.uuid
                         or previous.remote_order_id or previous.origin != str(config)):
            raise UserError('Only a locally rejected sale can be rebuilt')
        obj = dict(v=3,event=previous.event if previous else str(uuid.uuid4()),order=o.uuid,shift=o.session_id.pilot_shift,
                   sold_utc=fields.Datetime.to_string(o.date_order),currency=o.currency_id.name,
                   total=o.amount_total,rounding=0,
                   lines=[dict(key=l.product_id.default_code or '',barcode=l.product_id.barcode or '',
                               name=l.product_id.name,
                               variant=attributes(l.product_id.product_template_attribute_value_ids),
                               options=attributes(l.attribute_value_ids),
                               qty=l.qty,unit=l.price_unit,
                               discount=l.discount,amount=l.price_subtotal_incl) for l in o.lines],
                   payments=[dict(key=p.payment_method_id.with_context(lang='en_US').name,
                                  kind=p.payment_method_id.type,
                                  amount=p.amount) for p in o.payment_ids])
        if o.pos_reference:
            obj['pos_reference'] = o.pos_reference
        try:
            validate(obj)
            state = 'review' if (o.to_invoice or o.fiscal_position_id or o.partner_id
                                 or o.lines.pack_lot_ids or o.lines.combo_parent_id or o.lines.custom_attribute_value_ids
                                 or len(encode(obj)) > 262144) else 'pending'
        except (ValueError,TypeError):
            state = 'review'
        if previous:
            old = json.loads(previous.payload)
            base = dict(obj, v=2, lines=[{k:v for k,v in line.items() if k not in ('name','variant','options')}
                                         for line in obj['lines']])
            base.pop('pos_reference', None)
            # Odoo can return persisted split payments in a different order.
            # Compare every entry, including duplicates, then preserve checkout order.
            if (sorted(old['payments'], key=encode) != sorted(base['payments'], key=encode)
                    or old != dict(base, payments=old['payments']) or state != 'pending'
                    or o.state not in ('paid','done','invoiced')):
                raise UserError('Order changed or still unsupported')
            obj['payments'] = old['payments']
            return previous.write(dict(payload=encode(obj),state=state,message=False))
        return queue.create(dict(origin=str(config),event=obj['event'],sale=o.uuid,
                          payload=encode(obj),state=state,order_id=o.id,
                          message='Unsupported sale' if state == 'review' else False))


class Sync(http.Controller):
    def _device(self):
        from werkzeug.exceptions import Forbidden
        if role() != 'central' or not request.httprequest.headers.get('Authorization','').startswith('Bearer '):
            raise Forbidden()
        devices = json.loads(os.environ.get('POS_SYNC_DEVICES','{}'))
        device = devices.get(str(request.env.uid))
        if not device or request.env.user.company_id.id != device['company']:
            raise Forbidden()
        return device

    @http.route('/api/sync/v1/push',type='http',auth='bearer',methods=['POST'],csrf=False)
    def push(self, **kwargs):
        device = self._device()
        raw = request.httprequest
        if raw.mimetype != 'application/json' or not 0 < (raw.content_length or 0) <= 262144:
            return request.make_json_response({'error':'invalid size or type'},status=400)
        obj = request.get_json_data()
        try:
            payload = validate(obj)
        except (ValueError,TypeError,OverflowError):
            return request.make_json_response({'error':'invalid payload'},status=400)
        q = request.env['pos.sync.stage'].sudo()
        return request.make_json_response(dict(event=obj['event'], **q._receive(device, obj, payload)))

    @http.route('/api/sync/v1/bootstrap',type='http',auth='bearer',methods=['GET'])
    def bootstrap(self, **kwargs):
        device = self._device()
        items = request.env['product.product'].sudo().search([
            ('company_id','in',[False,device['company']]),('available_in_pos','=',True),
            ('default_code','in',device.get('skus', []))])
        return request.make_json_response({'protocol':3,'pos_reference':True,'products':[
            dict(key=p.default_code,name=p.name,price=p.lst_price) for p in items
        ]},headers=[('Cache-Control','no-store')])
