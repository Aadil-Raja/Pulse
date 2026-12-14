from odoo import fields, models


class PosSaleOngoing(models.TransientModel):
    _name = 'pos.sale.ongoing'
    _description = 'Point of Sale Ongoing Session Report'

    session_ids = fields.Many2many('pos.session',
                                   string='POS Ongoing Sessions',
                                   required=True,
                                   help="Currently ongoing sessions",
                                   domain=[('state', '=', 'opened')])

    def action_generate_report(self):
        data = {'session_ids': self.session_ids.ids}
        return self.env.ref(
            'advanced_pos_reports.pos_ongoing_session_report').report_action(
            [], data=data)
