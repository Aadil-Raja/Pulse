from odoo import models

class ProductProduct(models.Model):
    _inherit = 'product.product'

    def action_get_warehouse_quant(self, pos_config_id):
        self.ensure_one()
        if self.type != 'consu':
            return 100000

        pos_config = self.env['pos.config'].browse(pos_config_id)
        warehouse = pos_config.picking_type_id.warehouse_id

        if not warehouse:
            return 0

        location = warehouse.lot_stock_id
        quant = self.env['stock.quant'].search([
            ('product_id', '=', self.id),
            ('location_id', '=', location.id),
        ])
        return sum(quant.mapped('available_quantity'))

