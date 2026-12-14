from odoo import models


class PosPayment(models.Model):
    _inherit = 'pos.payment'

    def get_payment_summary(self, order_ids):
        payments_summary = []
        if order_ids:
            self.env.cr.execute("""
                SELECT method.name,method.id, sum(amount) total
                FROM pos_payment AS payment,
                     pos_payment_method AS method
                WHERE payment.payment_method_id = method.id
                    AND payment.pos_order_id IN %s
                GROUP BY method.name,method.id
                """, (tuple(order_ids),))
            payments_summary = self.env.cr.dictfetchall()
        return payments_summary
