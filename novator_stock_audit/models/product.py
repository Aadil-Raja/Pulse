from odoo import models


class ProductTemplate(models.Model):
    _inherit = 'product.template'

    def action_novator_stock_audit(self):
        self.ensure_one()
        return self.env['novator.stock.audit']._open_for_product(self.product_variant_id)


class ProductProduct(models.Model):
    _inherit = 'product.product'

    def action_novator_stock_audit(self):
        self.ensure_one()
        return self.env['novator.stock.audit']._open_for_product(self)
