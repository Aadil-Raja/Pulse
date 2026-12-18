from uuid import uuid4

from odoo.tests import tagged
from odoo.addons.point_of_sale.tests.common import TestPoSCommon

from ..protocol import encode


@tagged('post_install', '-at_install')
class TestPosting(TestPoSCommon):
    def setUp(self):
        super().setUp()
        self.config = self.basic_config
        self.open_new_session()
        self.env['product.product'].create(dict(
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

    def test_duplicate_after_close(self):
        result = self.receive()
        self.assertEqual(result['status'], 'posted', result)
        order = self.env['pos.order'].browse(result['order_id'])
        self.assertEqual(order.state, 'paid')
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
