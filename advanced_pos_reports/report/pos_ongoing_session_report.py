from odoo import api, fields, models


class ReportPosOngoingSession(models.AbstractModel):
    _name = 'report.advanced_pos_reports.report_pos_ongoing_session'
    _description = "Ongoing POS Session Report"

    def get_ongoing_sessions_details(self, session_ids=False):
        sessions = self.env['pos.session']
        amount_total_without_tax = 0
        amount_total_return = 0
        orders = []
        if session_ids:
            sessions = self.env['pos.session'].search(
                [('state', '=', 'opened'),
                 ('id', 'in', session_ids)])
            for session in sessions:
                for order in session.order_ids.filtered(
                        lambda x: x.state in ['paid', 'done', 'invoiced']):
                    orders.append(order.id)
                    currency = order.currency_id
                    amount_untaxed = currency.round(
                        sum(line.price_subtotal for line in order.lines))
                    amount_return = sum(
                        payment.amount < 0 and payment.amount or 0 for payment
                        in
                        order.payment_ids)
                    amount_total_without_tax += amount_untaxed
                    amount_total_return += amount_return
        order_ids = self.env["pos.order"].browse(orders)
        user_currency = self.env.company.currency_id
        total = 0.0
        for order in order_ids:
            if user_currency != order.pricelist_id.currency_id:
                total += order.pricelist_id.currency_id._convert(
                    order.amount_total, user_currency, order.company_id,
                    order.date_order or fields.Date.today())
            else:
                total += order.amount_total
        categories = []
        if order_ids:
            self.env.cr.execute("""
            SELECT category.name, sum(price_subtotal_incl) as amount
            FROM pos_order_line AS line 
            INNER JOIN product_product AS product ON line.product_id = product.id 
            INNER JOIN product_template AS template ON  product.product_tmpl_id = template.id
            INNER JOIN pos_category_product_template_rel as categ ON product.product_tmpl_id = categ.product_template_id
            INNER JOIN pos_category AS category ON categ.pos_category_id = category.id 
            WHERE line.order_id IN %s GROUP BY category.name """, (tuple(order_ids.ids),))
            categories = self.env.cr.dictfetchall()

        payment_ids = self.env["pos.payment"].search(
            [('pos_order_id', 'in', order_ids.ids)]).ids
        if payment_ids:
            self.env.cr.execute("""
                SELECT method.name, sum(amount) total
                FROM pos_payment AS payment,
                     pos_payment_method AS method
                WHERE payment.payment_method_id = method.id
                    AND payment.id IN %s
                GROUP BY method.name
            """, (tuple(payment_ids),))
            payments = self.env.cr.dictfetchall()
        else:
            payments = []
        return {
            'sessions': sessions,
            'categories': categories,
            'today': fields.Datetime.now(),
            'total_paid': user_currency.round(total),
            'amount_total_without_tax': amount_total_without_tax,
            'amount_return': amount_total_return,
            'amount_total': total,
            'payments': payments,
            'currency_precision': user_currency.decimal_places,
        }

    @api.model
    def _get_report_values(self, docids, data=None):
        data = dict(data or {})
        data.update(self.get_ongoing_sessions_details(data['session_ids']))
        return data
