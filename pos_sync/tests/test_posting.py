import json
import os
from unittest.mock import patch, mock_open, Mock
from uuid import uuid4
import requests

from odoo.tests import tagged
from odoo.addons.point_of_sale.tests.common import TestPoSCommon

from ..protocol import encode, validate
from ..posting import match_payment, InvalidSale


@tagged('post_install', '-at_install')
class TestPosting(TestPoSCommon):
    def setUp(self):
        super().setUp()
        self.config = self.basic_config
        self.open_new_session()
        self.tea = self.env['product.product'].create(dict(
            name='Test tea', default_code='PILOT-TEA', available_in_pos=True,
            is_storable=True, taxes_id=[(5, 0, 0)], list_price=150,
        ))
        self.queue = self.env['pos.sync.stage'].sudo()
        self.device = dict(code='TEST', company=self.config.company_id.id,
                           config=self.config.id, skus=['PILOT-TEA'])
        self.sale = dict(
            v=1, event=str(uuid4()), order=str(uuid4()), shift=str(uuid4()),
            currency=self.currency.name, total=150, rounding=0,
            sold_utc='2026-01-01 12:00:00',
            lines=[dict(key='PILOT-TEA', qty=1, unit=150, discount=0, amount=150)],
            payments=[dict(key=self.cash_pm1.name, amount=150)],
        )

    def receive(self):
        return self.queue._receive(self.device, self.sale, encode(self.sale))

    def opening(self):
        return dict(v=1, event=self.sale['shift'], shift=self.sale['shift'],
                    notes='Drawer 1', cash=50, currency=self.currency.name, cash_control=True)

    def close_empty(self):
        self.pos_session.post_closing_cash_details(0)
        self.pos_session.update_closing_control_state_session('test')
        self.assertTrue(self.pos_session.close_session_from_ui()['successful'])

    def test_open_before_sales_and_replay(self):
        data = self.opening()
        self.assertEqual(self.queue._receive_opening(self.device, data)['status'], 'retry')
        self.assertFalse(self.pos_session.sync_source_shift)
        self.close_empty()
        bad = dict(data, currency='EUR' if self.currency.name != 'EUR' else 'USD')
        self.assertEqual(self.queue._receive_opening(self.device, bad)['status'], 'review')
        self.assertFalse(self.config.current_session_id)
        result = self.queue._receive_opening(self.device, data)
        self.assertEqual(result['status'], 'opened', result)
        session = self.config.current_session_id
        self.assertEqual(session.id, result['session_id'])
        self.assertEqual(session.cash_register_balance_start, 50)
        self.assertEqual(session.opening_notes, 'Drawer 1')
        self.assertEqual(session.sync_source_shift, self.sale['shift'])
        self.assertEqual(self.queue._receive_opening(self.device, data),
                         dict(status='duplicate', session_id=session.id))
        self.assertEqual(self.queue._receive_opening(self.device, dict(data, cash=40))['status'], 'conflict')
        self.assertEqual(self.receive()['status'], 'posted')
        self.assertEqual(session.order_ids.amount_total, 150)
        self.assertEqual(session.cash_register_balance_end, 200)

    def test_offline_opening_and_order_sequence(self):
        self.close_empty()
        with patch.dict(os.environ, POS_SYNC_ROLE='till', POS_SYNC_CONFIG=str(self.config.id),
                        POS_SYNC_URL='https://test.invalid'):
            session = self.open_new_session(50)
            session.set_opening_control(99, 'ignored')
            row = self.queue.search([('event', '=', session.pilot_shift)])
            self.assertEqual(row.state, 'pending')
            self.assertEqual(json.loads(row.payload)['cash'], 50)
            self.sale['shift'] = session.pilot_shift
            sale = self.queue.create(dict(origin=row.origin, sale=self.sale['order'],
                                          event=self.sale['event'], payload=encode(self.sale), state='pending'))
            def reply(**data):
                return Mock(status_code=200, json=lambda: data)
            responses = [
                requests.ConnectionError(), reply(protocol=3, session_open=True),
                reply(event=row.event, status='retry'), reply(protocol=3, session_open=True),
                reply(event=row.event, status='duplicate', session_id=42),
                reply(event=sale.event, status='posted', order_id=123),
            ]
            with patch('builtins.open', mock_open(read_data='test')), patch(
                    'requests.request', side_effect=responses) as send:
                self.assertEqual(self.queue._run_once(), 0)
                self.assertEqual(self.queue._run_once(), 0)
                self.assertEqual(sale.state, 'pending')
                self.assertEqual(self.queue._run_once(), 1)
                self.assertEqual([call.args[1].split('/')[-1] for call in send.call_args_list],
                                 ['bootstrap', 'bootstrap', 'open', 'bootstrap', 'open', 'push'])
            self.assertEqual(row.remote_session_id, 42)
            self.assertEqual(sale.remote_order_id, 123)

    def test_automatic_matching(self):
        self.device.pop('skus')
        self.tea.barcode = 'PILOT-001'
        self.sale['v'] = 2
        self.sale['lines'][0].update(key='', barcode=self.tea.barcode)
        self.sale['payments'][0].update(key='Local cash desk', kind='cash')
        validate(dict(self.sale, currency='PKR'))
        result = self.receive()
        self.assertEqual(result['status'], 'posted', result)
        order = self.env['pos.order'].browse(result['order_id'])
        self.assertEqual(order.lines.product_id, self.tea)
        self.assertEqual(order.payment_ids.payment_method_id, self.cash_pm1)

    def test_conflicting_identifiers_and_restrictions(self):
        self.tea.barcode = 'PILOT-001'
        self.sale['lines'][0]['barcode'] = 'PILOT-002'
        self.assertEqual(self.receive()['status'], 'review')
        self.sale['lines'][0].update(key='', barcode=self.tea.barcode)
        self.device['skus'] = []
        self.assertEqual(self.receive()['status'], 'review')
        self.assertFalse(self.pos_session.order_ids)

    def test_payment_selection(self):
        methods = self.cash_pm1 | self.bank_pm1
        payment = dict(key='  ' + self.cash_pm1.name.swapcase() + ' ', kind='cash', amount=150)
        self.assertEqual(match_payment(methods, {}, payment), self.cash_pm1)
        payment.update(kind='bank', key=self.cash_pm1.name)
        with self.assertRaises(InvalidSale):
            match_payment(methods, {}, payment)
        payment['key'] = 'Unknown wallet'
        other = self.bank_pm1.copy(dict(name='Second bank'))
        with self.assertRaises(InvalidSale):
            match_payment(methods | other, {}, payment)

    def test_name_options_currency_and_split_payment(self):
        self.device.pop('skus')
        attr = self.env['product.attribute'].create(dict(name='Pilot size', create_variant='no_variant'))
        value = self.env['product.attribute.value'].create(dict(name='S', attribute_id=attr.id))
        self.tea.product_tmpl_id.write({'attribute_line_ids': [(0, 0, {
            'attribute_id': attr.id, 'value_ids': [(6, 0, value.ids)]})]})
        self.tea.product_tmpl_id.attribute_line_ids._update_product_template_attribute_values()
        self.tea.default_code = False
        self.sale.update(v=3, payments=[
            dict(key=self.cash_pm1.name, kind='cash', amount=100),
            dict(key=self.bank_pm1.name, kind='bank', amount=50)])
        self.sale['lines'][0].update(key='', barcode='', name=self.tea.name, variant=[],
                                     options=[['Pilot size', 'S']])
        validate(dict(self.sale, currency='USD'))
        self.sale['currency'] = 'EUR' if self.currency.name != 'EUR' else 'USD'
        self.assertEqual(self.receive()['status'], 'review')
        self.sale['currency'] = self.currency.name
        other = self.env['product.product'].create(dict(name=self.tea.name, available_in_pos=True))
        self.assertEqual(self.receive()['status'], 'review')
        other.active = False
        result = self.receive()
        self.assertEqual(result['status'], 'posted', result)
        order = self.env['pos.order'].browse(result['order_id'])
        self.assertEqual(order.lines.attribute_value_ids.name, 'S')
        self.assertEqual(len(order.payment_ids), 2)

    def test_receipt_reference_and_replay(self):
        ref = 'Order 00009-001-0002'
        self.sale.update(v=3, pos_reference=ref)
        self.sale['lines'][0].update(barcode='', name=self.tea.name, variant=[], options=[])
        self.sale['payments'][0]['kind'] = 'cash'
        validate(self.sale)
        with self.assertRaises(ValueError):
            validate(dict(self.sale, pos_reference='  '))
        result = self.receive()
        self.assertEqual(result['status'], 'posted', result)
        order = self.env['pos.order'].browse(result['order_id'])
        self.assertEqual(order.pos_reference, ref)
        self.assertEqual(order.uuid, self.sale['order'])
        self.assertEqual(self.receive(), dict(status='duplicate', order_id=order.id))
        row = self.queue.search([('order_id', '=', order.id)])
        self.assertEqual(row.origin, self.device['code'])
        # Reuse the isolated order as a till order to verify outgoing serialization.
        row.unlink()
        self.assertEqual(json.loads(order._queue_sale().payload)['pos_reference'], ref)

    def test_duplicate_after_close(self):
        result = self.receive()
        self.assertEqual(result['status'], 'posted', result)
        order = self.env['pos.order'].browse(result['order_id'])
        self.assertEqual(order.state, 'paid')
        self.assertEqual(order.pos_reference, 'TEST/' + self.sale['order'])
        self.assertEqual(order.payment_ids.amount, 150)
        session = self.pos_session
        session.cash_register_balance_end_real = session.cash_register_balance_end
        session.action_pos_session_closing_control()
        self.assertEqual(session.move_id.state, 'posted')
        self.assertEqual(order.picking_ids.state, 'done')
        self.assertEqual(self.receive(), dict(status='duplicate', order_id=order.id))
        self.sale['total'] = 151
        self.assertEqual(self.receive()['status'], 'conflict')
        self.assertEqual(session.order_ids, order)

    def test_rollback_and_shift_isolation(self):
        self.sale['lines'][0]['unit'] = 140
        self.assertEqual(self.receive()['status'], 'review')
        self.assertFalse(self.pos_session.sync_source_shift)
        self.assertFalse(self.queue.search([('sale', '=', self.sale['order'])]))
        self.sale['lines'][0]['unit'] = 150
        self.assertEqual(self.receive()['status'], 'posted')
        self.sale.update(event=str(uuid4()), order=str(uuid4()), shift=str(uuid4()))
        self.assertEqual(self.receive()['status'], 'retry')
        self.assertEqual(len(self.pos_session.order_ids), 1)
