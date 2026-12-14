from odoo import api, fields, models


class ReportPosTopSellingCategories(models.AbstractModel):
    _name = 'report.advanced_pos_reports.report_pos_top_selling_categories'
    _description = "Report for Top Selling POS Categories"

    def get_top_selling_categories_details(self, no_of_categories=None,
                                           start_date=False, end_date=False):
        order_ids = self.env["pos.order"].search(
            [('date_order', '>=', start_date),
             ('date_order', '<=', end_date),
             ('state', 'in', ['paid', 'done', 'invoiced'])])
        categories = []
        if order_ids:
            query = """
                    SELECT category.name, sum(price_subtotal_incl) as amount
                        FROM pos_order_line AS line 
                        INNER JOIN product_product AS product ON line.product_id = product.id 
                        INNER JOIN product_template AS template ON  product.product_tmpl_id = template.id
                        INNER JOIN pos_category_product_template_rel as categ ON product.product_tmpl_id = categ.product_template_id
                        INNER JOIN pos_category AS category ON categ.pos_category_id = category.id WHERE line.order_id IN %s GROUP BY category.name ORDER BY amount DESC 
                    """

            if no_of_categories and no_of_categories > 0:
                query += " LIMIT %s"
                self.env.cr.execute(query,
                                    (tuple(order_ids.ids), no_of_categories))
            else:
                self.env.cr.execute(query, (tuple(order_ids.ids),))
            categories = self.env.cr.dictfetchall()
        return {
            'categories': categories or [],
            'today': fields.Datetime.now(),
            'start_date': start_date,
            'end_date': end_date
        }

    @api.model
    def _get_report_values(self, docids, data=None):
        data = dict(data or {})
        data.update(
            self.get_top_selling_categories_details(data['no_of_categories'],
                                                    data['start_date'],
                                                    data['end_date']))
        return data
