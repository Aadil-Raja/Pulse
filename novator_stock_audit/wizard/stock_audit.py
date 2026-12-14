from datetime import datetime, time, timedelta

import pytz
from markupsafe import Markup, escape

from odoo import api, fields, models, release, _
from odoo.exceptions import UserError
from odoo.tools import float_is_zero, float_round

MOVEMENT_TYPES = [
    ('purchase', 'in'),
    ('customer_return', 'in'),
    ('transfer_in', 'in'),
    ('adjust_in', 'in'),
    ('production_in', 'in'),
    ('virtual_in', 'in'),
    ('other_in', 'in'),
    ('sale', 'out'),
    ('sale_kit', 'out'),
    ('vendor_return', 'out'),
    ('transfer_out', 'out'),
    ('adjust_out', 'out'),
    ('scrap', 'out'),
    ('production_out', 'out'),
    ('virtual_out', 'out'),
    ('other_out', 'out'),
    ('internal', 'internal'),
]
DIRECTION = dict(MOVEMENT_TYPES)
ALWAYS_SHOWN = {'purchase', 'vendor_return', 'sale', 'customer_return',
                'transfer_in', 'transfer_out', 'adjust_in', 'adjust_out', 'scrap'}

MOVEMENT_SELECTION = [
    ('purchase', 'Purchased (received from vendors)'),
    ('customer_return', 'Customer returns'),
    ('transfer_in', 'Transfers in (from other locations)'),
    ('adjust_in', 'Inventory adjustments (+)'),
    ('production_in', 'Manufactured'),
    ('virtual_in', 'Received from virtual locations'),
    ('other_in', 'Other receipts'),
    ('sale', 'Sold (delivered to customers)'),
    ('sale_kit', 'Sold inside kits / bundles'),
    ('vendor_return', 'Returned to vendors'),
    ('transfer_out', 'Transfers out (to other locations)'),
    ('adjust_out', 'Inventory adjustments (-)'),
    ('scrap', 'Scrapped'),
    ('production_out', 'Consumed in manufacturing'),
    ('virtual_out', 'Issued to virtual locations (gifts, samples, ...)'),
    ('other_out', 'Other issues'),
    ('internal', 'Internal moves inside the audited locations'),
]

LEDGER_MODULE = 'daily_stock_ledger'


class NovatorStockAudit(models.TransientModel):
    _name = 'novator.stock.audit'
    _description = 'Product Stock Audit'
    _check_company_auto = True

    @api.model
    def _default_date_from(self):
        return fields.Date.context_today(self).replace(day=1)

    company_id = fields.Many2one(
        'res.company', required=True, default=lambda self: self.env.company)
    product_id = fields.Many2one(
        'product.product', string='Product', required=True, check_company=True,
        domain="[('is_storable', '=', True)]")
    uom_name = fields.Char(related='product_id.uom_id.name', string='Unit')
    lot_id = fields.Many2one(
        'stock.lot', string='Lot / Serial', check_company=True,
        domain="[('product_id', '=', product_id)]",
        help='Leave empty to audit all lots of the product.')
    date_from = fields.Date('From', required=True, default=_default_date_from)
    date_to = fields.Date('To', required=True, default=fields.Date.context_today)
    warehouse_ids = fields.Many2many(
        'stock.warehouse', string='Warehouses', check_company=True,
        help='Audit the internal locations of these warehouses. '
             'Leave empty (and no locations) to audit the whole company.')
    location_ids = fields.Many2many(
        'stock.location', string='Locations', check_company=True,
        domain="[('usage', '=', 'internal')]",
        help='Audit these locations and their sub-locations. Takes priority over warehouses.')

    state = fields.Selection([('draft', 'Draft'), ('done', 'Done')], default='draft')
    scope_label = fields.Char('Audited locations', readonly=True)
    period_label = fields.Char('Period', readonly=True)
    opening_qty = fields.Float('Opening stock', digits='Product Unit of Measure', readonly=True)
    total_in = fields.Float('Received (+)', digits='Product Unit of Measure', readonly=True)
    total_out = fields.Float('Issued (-)', digits='Product Unit of Measure', readonly=True)
    closing_qty = fields.Float('Closing stock', digits='Product Unit of Measure', readonly=True)
    net_sold_qty = fields.Float(
        'Net sold', digits='Product Unit of Measure', readonly=True,
        help='Delivered to customers (directly and inside kits / bundles) minus customer returns.')
    kit_sold_qty = fields.Float('Sold inside kits', digits='Product Unit of Measure', readonly=True)
    purchased_qty = fields.Float('Purchased', digits='Product Unit of Measure', readonly=True)
    vendor_return_qty = fields.Float('Returned to vendors', digits='Product Unit of Measure', readonly=True)
    sold_qty = fields.Float('Sold', digits='Product Unit of Measure', readonly=True,
                            help='Delivered to customers, directly and inside kits / bundles.')
    customer_return_qty = fields.Float('Returned by customers', digits='Product Unit of Measure', readonly=True)
    other_qty = fields.Float('Other', digits='Product Unit of Measure', readonly=True,
                             help='Net of transfers, adjustments, scrap, gifts and manufacturing.')
    other_detail = fields.Char('Other movements', readonly=True)
    story = fields.Html('What happened', readonly=True, sanitize=True)
    check_qty = fields.Float(
        'On hand per Odoo', digits='Product Unit of Measure', readonly=True,
        help="Quantity in stock today (quants) minus everything that moved after the period: "
             "Odoo's own on-hand figure for the end of the period.")
    difference_qty = fields.Float('Difference', digits='Product Unit of Measure', readonly=True)
    check_ok = fields.Boolean('Matches Odoo', readonly=True)
    line_ids = fields.One2many('novator.stock.audit.line', 'audit_id', string='Movements', readonly=True)

    ledger_installed = fields.Boolean(compute='_compute_ledger_installed')

    @api.depends('product_id')
    def _compute_display_name(self):
        for audit in self:
            audit.display_name = _('Stock Audit: %s') % audit.product_id.display_name \
                if audit.product_id else _('Product Stock Audit')

    def _compute_ledger_installed(self):
        installed = bool(self.env['ir.module.module'].sudo().search_count(
            [('name', '=', LEDGER_MODULE), ('state', '=', 'installed')]))
        for audit in self:
            audit.ledger_installed = installed

    @api.onchange('product_id')
    def _onchange_product_id(self):
        if self.lot_id and self.lot_id.product_id != self.product_id:
            self.lot_id = False

    def _period_bounds(self):
        self.ensure_one()
        tz_name = self.env.context.get('tz') or self.env.user.tz or 'UTC'
        try:
            tz = pytz.timezone(tz_name)
        except pytz.UnknownTimeZoneError:
            tz = pytz.utc

        def to_utc(day):
            local = tz.localize(datetime.combine(day, time.min))
            return local.astimezone(pytz.utc).replace(tzinfo=None)

        return to_utc(self.date_from), to_utc(self.date_to + timedelta(days=1))

    def _scope_locations(self):
        self.ensure_one()
        Location = self.env['stock.location'].with_context(active_test=False)
        if self.location_ids:
            roots = self.location_ids
        elif self.warehouse_ids:
            roots = self.warehouse_ids.view_location_id
        else:
            return Location.search([
                ('usage', '=', 'internal'), ('company_id', '=', self.company_id.id)])
        return Location.search([('id', 'child_of', roots.ids), ('usage', '=', 'internal')])

    def _scope_text(self):
        if self.location_ids:
            return ', '.join(self.location_ids.mapped('complete_name'))
        if self.warehouse_ids:
            return ', '.join(self.warehouse_ids.mapped('name'))
        return _('All warehouses of %s') % self.company_id.name

    def _base_domain(self):
        domain = [('product_id', '=', self.product_id.id), ('state', '=', 'done'),
                  ('company_id', '=', self.company_id.id)]
        if self.lot_id:
            domain.append(('lot_id', '=', self.lot_id.id))
        return domain

    @api.model
    def _sum_field(self, model, domain, field):
        Model = self.env[model]
        if release.version_info[0] >= 17:
            res = Model._read_group(domain, aggregates=['%s:sum' % field])
            return (res[0][0] or 0.0) if res else 0.0
        res = Model.read_group(domain, [field], [])
        return (res[0].get(field) or 0.0) if res else 0.0

    def _ml_qty(self, move_line):
        if 'quantity_product_uom' in move_line._fields:
            return move_line.quantity_product_uom
        return move_line.product_uom_id._compute_quantity(
            move_line.qty_done, move_line.product_id.uom_id, rounding_method='HALF-UP')

    def _sum_moved(self, domain):
        MoveLine = self.env['stock.move.line']
        if 'quantity_product_uom' in MoveLine._fields:
            return self._sum_field('stock.move.line', domain, 'quantity_product_uom')
        total = 0.0
        for group in MoveLine.read_group(domain, ['qty_done', 'product_uom_id'], ['product_uom_id'], lazy=False):
            uom = self.env['uom.uom'].browse(group['product_uom_id'][0])
            total += uom._compute_quantity(group['qty_done'] or 0.0, self.product_id.uom_id, rounding_method='HALF-UP')
        return total

    def _net_flow(self, loc_ids, extra_domain):
        base = self._base_domain() + extra_domain
        qty_in = self._sum_moved(base + [('location_dest_id', 'in', loc_ids),
                                         ('location_id', 'not in', loc_ids)])
        qty_out = self._sum_moved(base + [('location_id', 'in', loc_ids),
                                          ('location_dest_id', 'not in', loc_ids)])
        return qty_in - qty_out

    def _rounding(self):
        uom = self.product_id.uom_id
        if 'rounding' in uom._fields and uom.rounding:
            return uom.rounding
        digits = self.env['decimal.precision'].precision_get('Product Unit') or 2
        return 10 ** -digits

    @api.model
    def _is_scrap(self, move, dest):
        if 'scrap_location' in dest._fields and dest.scrap_location:
            return True
        if 'scrap_id' in move._fields and move.scrap_id:
            return True
        if 'scrap_ids' in move._fields and move.scrap_ids:
            return True
        return bool('is_scrap' in move._fields and move.is_scrap)

    @api.model
    def _is_adjustment(self, move):
        if 'is_inventory' in move._fields and move.is_inventory:
            return True
        if 'inventory_id' in move._fields and move.inventory_id:
            return True
        return not move.picking_id

    @api.model
    def _kit_product(self, move):
        bom_line = move.bom_line_id if 'bom_line_id' in move._fields else False
        if bom_line and bom_line.bom_id.type == 'phantom' and bom_line.product_id == move.product_id:
            return bom_line.bom_id.product_id or bom_line.bom_id.product_tmpl_id
        return False

    @api.model
    def _detail_name(self, key, move_line):
        if key == 'sale_kit':
            return self._kit_product(move_line.move_id).display_name
        if key == 'virtual_out':
            return move_line.location_dest_id.name
        if key == 'virtual_in':
            return move_line.location_id.name
        return False

    @api.model
    def _classify(self, move_line, loc_set):
        src_in = move_line.location_id.id in loc_set
        dst_in = move_line.location_dest_id.id in loc_set
        if src_in and dst_in:
            return 'internal'
        move = move_line.move_id
        if dst_in:
            usage = move_line.location_id.usage
            if usage == 'inventory' and not self._is_adjustment(move):
                return 'virtual_in'
            return {
                'supplier': 'purchase',
                'customer': 'customer_return',
                'inventory': 'adjust_in',
                'production': 'production_in',
                'internal': 'transfer_in',
                'transit': 'transfer_in',
            }.get(usage, 'other_in')
        if src_in:
            dest = move_line.location_dest_id
            if self._is_scrap(move, dest):
                return 'scrap'
            if dest.usage == 'inventory' and not self._is_adjustment(move):
                return 'virtual_out'
            if dest.usage == 'customer' and self._kit_product(move):
                return 'sale_kit'
            return {
                'customer': 'sale',
                'supplier': 'vendor_return',
                'inventory': 'adjust_out',
                'production': 'production_out',
                'internal': 'transfer_out',
                'transit': 'transfer_out',
            }.get(dest.usage, 'other_out')
        return False

    def _period_move_lines(self, loc_ids):
        start, end = self._period_bounds()
        return self.env['stock.move.line'].search(
            self._base_domain() + [
                ('date', '>=', start), ('date', '<', end),
                '|', ('location_id', 'in', loc_ids), ('location_dest_id', 'in', loc_ids),
            ], order='date, id')

    def action_run(self):
        self.ensure_one()
        if self.date_from > self.date_to:
            raise UserError(_('The start date must be on or before the end date.'))
        locations = self._scope_locations()
        if not locations:
            raise UserError(_('No internal locations found for the selected warehouses or locations.'))
        loc_ids = locations.ids
        loc_set = set(loc_ids)
        start, end = self._period_bounds()
        rounding = self._rounding()

        opening = self._net_flow(loc_ids, [('date', '<', start)])

        buckets = {key: {'qty': 0.0, 'ids': [], 'detail': {}} for key, _dir in MOVEMENT_TYPES}
        for ml in self._period_move_lines(loc_ids):
            key = self._classify(ml, loc_set)
            if key:
                buckets[key]['qty'] += self._ml_qty(ml)
                buckets[key]['ids'].append(ml.id)
                name = self._detail_name(key, ml)
                if name:
                    detail = buckets[key]['detail']
                    detail[name] = detail.get(name, 0.0) + self._ml_qty(ml)

        total_in = sum(b['qty'] for k, b in buckets.items() if DIRECTION[k] == 'in')
        total_out = sum(b['qty'] for k, b in buckets.items() if DIRECTION[k] == 'out')
        closing = opening + total_in - total_out
        kit_sold = buckets['sale_kit']['qty']
        net_sold = buckets['sale']['qty'] + kit_sold - buckets['customer_return']['qty']

        quant_domain = [('product_id', '=', self.product_id.id), ('location_id', 'in', loc_ids)]
        if self.lot_id:
            quant_domain.append(('lot_id', '=', self.lot_id.id))
        on_hand_now = self.sudo()._sum_field('stock.quant', quant_domain, 'quantity')
        check = on_hand_now - self._net_flow(loc_ids, [('date', '>=', end)])
        difference = float_round(closing - check, precision_rounding=rounding)

        lines = []
        for seq, (key, direction) in enumerate(MOVEMENT_TYPES):
            bucket = buckets[key]
            if not bucket['ids'] and key not in ALWAYS_SHOWN:
                continue
            qty = float_round(bucket['qty'], precision_rounding=rounding)
            lines.append((0, 0, {
                'sequence': seq,
                'key': key,
                'direction': direction,
                'qty_in': qty if direction == 'in' else 0.0,
                'qty_out': qty if direction == 'out' else 0.0,
                'qty_internal': qty if direction == 'internal' else 0.0,
                'move_count': len(bucket['ids']),
                'detail': ', '.join('%s: %s' % (name, self._fmt_qty(q, rounding))
                                    for name, q in sorted(bucket['detail'].items())) or False,
                'move_line_ids': [(6, 0, bucket['ids'])],
            }))

        self.line_ids.unlink()
        self.write({
            'state': 'done',
            'scope_label': self._scope_text(),
            'period_label': '%s - %s' % (
                fields.Date.to_string(self.date_from), fields.Date.to_string(self.date_to)),
            'opening_qty': float_round(opening, precision_rounding=rounding),
            'total_in': float_round(total_in, precision_rounding=rounding),
            'total_out': float_round(total_out, precision_rounding=rounding),
            'closing_qty': float_round(closing, precision_rounding=rounding),
            'net_sold_qty': float_round(net_sold, precision_rounding=rounding),
            'kit_sold_qty': float_round(kit_sold, precision_rounding=rounding),
            **self._summary_values(buckets, opening, closing, check, rounding),
            'check_qty': float_round(check, precision_rounding=rounding),
            'difference_qty': difference,
            'check_ok': float_is_zero(difference, precision_rounding=rounding),
            'line_ids': lines,
        })
        return True

    def _other_labels(self):
        return {
            'transfer_in': (_('transferred in'), 1),
            'transfer_out': (_('transferred out'), -1),
            'adjust_in': (_('added by stock counts'), 1),
            'adjust_out': (_('removed by stock counts'), -1),
            'scrap': (_('scrapped'), -1),
            'production_in': (_('manufactured'), 1),
            'production_out': (_('used in manufacturing'), -1),
            'virtual_in': (_('received from virtual locations'), 1),
            'virtual_out': (_('issued'), -1),
            'other_in': (_('other receipts'), 1),
            'other_out': (_('other issues'), -1),
        }

    def _summary_values(self, buckets, opening, closing, check, rounding):
        def esc(value):
            return str(escape(value))

        def q(key):
            return float_round(buckets[key]['qty'], precision_rounding=rounding)

        def n(qty):
            return self._fmt_qty(qty, rounding)

        def detail(key):
            items = sorted(buckets[key]['detail'].items())
            if len(items) == 1:
                return esc(items[0][0])
            return ', '.join('%s (%s)' % (esc(k), n(v)) for k, v in items)

        uom = esc(self.product_id.uom_id.name)
        direct, kit, returned = q('sale'), q('sale_kit'), q('customer_return')
        purchased, vendor_ret = q('purchase'), q('vendor_return')
        sold = direct + kit
        other_net, other_parts = 0.0, []
        for key, (label, sign) in self._other_labels().items():
            qty = q(key)
            if not qty:
                continue
            other_net += sign * qty
            if key in ('virtual_out', 'virtual_in') and buckets[key]['detail']:
                where = ', '.join(buckets[key]['detail'])
                text = (_('%(qty)s to %(where)s') if key == 'virtual_out' else _('%(qty)s from %(where)s')) % {
                    'qty': n(qty), 'where': where}
            else:
                text = '%s %s' % (n(qty), label)
            other_parts.append(text)

        date_from = esc(fields.Date.to_string(self.date_from))
        date_to = esc(fields.Date.to_string(self.date_to))
        items = [_('On %(date)s there were <b>%(qty)s</b> %(uom)s in stock.') % {
            'date': date_from, 'qty': n(opening), 'uom': uom}]
        if purchased or vendor_ret:
            text = _('<b>%(qty)s</b> were received from vendors (purchases).') % {'qty': n(purchased)}
            if vendor_ret:
                text += ' ' + _('<b>%(qty)s</b> were sent back to vendors.') % {'qty': n(vendor_ret)}
            items.append(text)
        if sold or returned:
            text = _('Customers took <b>%(qty)s</b>') % {'qty': n(sold)}
            if kit:
                text += ' ' + _('(%(direct)s on their own, %(kit)s inside %(kits)s)') % {
                    'direct': n(direct), 'kit': n(kit), 'kits': detail('sale_kit')}
            text += '.'
            if returned:
                text += ' ' + _('They returned <b>%(ret)s</b>, so <b>%(net)s</b> were sold in total.') % {
                    'ret': n(returned), 'net': n(sold - returned)}
            items.append(text)
            if kit:
                items.append(_('Note: Odoo\'s "Sold" figure and Sales Analysis count the %(kit)s units sold inside '
                               'kits or bundles under the kit product, not under this product, so they show less.')
                             % {'kit': n(kit)})
        if other_parts:
            items.append(_('Other movements: %s.') % esc(', '.join(other_parts)))
        items.append(_('On %(date)s there are <b>%(qty)s</b> %(uom)s in stock.') % {
            'date': date_to, 'qty': n(closing), 'uom': uom})
        if float_is_zero(closing - check, precision_rounding=rounding):
            items.append(_('This matches the stock quantity in Odoo.'))
        else:
            items.append(_('Odoo shows %(odoo)s, a difference of %(diff)s. Check moves in other companies or '
                           'locations outside this audit.') % {'odoo': n(check), 'diff': n(closing - check)})
        story = Markup('<ul class="mb-0">%s</ul>') % Markup(''.join('<li>%s</li>' % i for i in items))
        return {
            'purchased_qty': purchased,
            'vendor_return_qty': vendor_ret,
            'sold_qty': sold,
            'customer_return_qty': returned,
            'other_qty': float_round(other_net, precision_rounding=rounding),
            'other_detail': ', '.join(other_parts) or False,
            'story': story,
        }

    @api.model
    def _fmt_qty(self, qty, rounding):
        qty = float_round(qty, precision_rounding=rounding)
        return ('%g' % qty) if qty == int(qty) else ('%s' % qty)

    def _move_line_action(self, move_lines, name):
        list_type = 'list' if release.version_info[0] >= 17 else 'tree'
        return {
            'type': 'ir.actions.act_window',
            'name': name,
            'res_model': 'stock.move.line',
            'view_mode': '%s,form' % list_type,
            'views': [(self.env.ref('stock.view_move_line_tree').id, list_type), (False, 'form')],
            'domain': [('id', 'in', move_lines.ids)],
            'context': {'create': False, 'edit': False, 'delete': False},
        }

    def action_open_all(self):
        self.ensure_one()
        move_lines = self._period_move_lines(self._scope_locations().ids)
        return self._move_line_action(
            move_lines, _('%(product)s: movements %(period)s') % {
                'product': self.product_id.display_name, 'period': self.period_label or ''})

    def action_print(self):
        self.ensure_one()
        if self.state != 'done':
            self.action_run()
        return self.env.ref('novator_stock_audit.action_report_stock_audit').report_action(self)

    @api.model
    def _open_for_product(self, product):
        audit = self.create({'product_id': product.id})
        audit.action_run()
        return {
            'type': 'ir.actions.act_window',
            'name': _('Product Stock Audit'),
            'res_model': self._name,
            'res_id': audit.id,
            'view_mode': 'form',
            'target': 'current',
        }

    def action_open_ledger(self):
        url = 'https://apps.odoo.com/apps/modules/%s.0/%s' % (release.version_info[0], LEDGER_MODULE)
        return {'type': 'ir.actions.act_url', 'url': url, 'target': 'new'}

    def _get_detail_rows(self):
        self.ensure_one()
        locations = self._scope_locations()
        loc_set = set(locations.ids)
        labels = dict(self.env['novator.stock.audit.line']._fields['key']._description_selection(self.env))
        balance = self.opening_qty
        rows = []
        for ml in self._period_move_lines(locations.ids):
            key = self._classify(ml, loc_set)
            if not key:
                continue
            qty = self._ml_qty(ml)
            qty_in = qty if DIRECTION[key] == 'in' else 0.0
            qty_out = qty if DIRECTION[key] == 'out' else 0.0
            balance += qty_in - qty_out
            picking = ml.picking_id or ml.move_id.picking_id
            rows.append({
                'date': ml.date,
                'reference': ml.reference or ml.move_id.reference or picking.name or '',
                'partner': picking.partner_id.display_name or '',
                'from': ml.location_id.complete_name,
                'to': ml.location_dest_id.complete_name,
                'lot': ml.lot_id.name or '',
                'type': labels.get(key, key) + (
                    ' (%s)' % self._detail_name(key, ml) if self._detail_name(key, ml) else ''),
                'qty_in': qty_in,
                'qty_out': qty_out,
                'qty_internal': qty if key == 'internal' else 0.0,
                'balance': balance,
            })
        return rows


class NovatorStockAuditLine(models.TransientModel):
    _name = 'novator.stock.audit.line'
    _description = 'Product Stock Audit Line'
    _order = 'sequence, id'

    audit_id = fields.Many2one('novator.stock.audit', required=True, ondelete='cascade')
    sequence = fields.Integer()
    key = fields.Selection(MOVEMENT_SELECTION, string='Movement', required=True)
    direction = fields.Selection([('in', 'In'), ('out', 'Out'), ('internal', 'Internal')])
    qty_in = fields.Float('In (+)', digits='Product Unit of Measure')
    qty_out = fields.Float('Out (-)', digits='Product Unit of Measure')
    qty_internal = fields.Float('Moved inside', digits='Product Unit of Measure')
    move_count = fields.Integer('Moves')
    detail = fields.Char('Breakdown')
    move_line_ids = fields.Many2many('stock.move.line', string='Move lines')

    def action_open_lines(self):
        self.ensure_one()
        label = dict(self._fields['key']._description_selection(self.env)).get(self.key)
        return self.audit_id._move_line_action(
            self.move_line_ids, '%s: %s' % (self.audit_id.product_id.display_name, label))
