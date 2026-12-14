from odoo import api, models


class PosConfig(models.Model):
    _inherit = 'pos.config'

    def get_location_summary(self, location_id):
        location_quant = self.env['stock.quant'].search(
            [('location_id', '=', int(location_id))])
        location_summary = []
        for quant in location_quant.filtered(
                lambda x: x.product_id.available_in_pos):
            location_summary.append({
                    'product_id': quant.product_id.id,
                    'product': quant.product_id.name,
                    'quantity': quant.available_quantity,
                })
        return location_summary


class PosSession(models.Model):
    _inherit = 'pos.session'

    @api.model
    def _load_pos_data_models(self, config_id):
        data = super()._load_pos_data_models(config_id)
        data += ['stock.location']
        return data


class StockLocation(models.Model):
    _inherit = 'stock.location'

    @api.model
    def _load_pos_data_fields(self, config_id):
        return ['id', 'name']

    def _load_pos_data(self, data):
        fields = self._load_pos_data_fields(data['pos.config']['data'][0]['id'])
        domain = [('usage', '=', 'internal')]
        return {
            'data': self.search_read(domain, fields,
                                     load=False) if domain is not False else [],
            'fields': fields,
        }
