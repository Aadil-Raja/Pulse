from odoo import api, fields, models


_REQUIRED_PARTNER_DEFAULTS = (
    ('group_rfq', 'default'),
    ('group_on', 'default'),
)


class ResPartner(models.Model):
    _inherit = 'res.partner'

    application_statistics = fields.Json(
        string='Stats',
        compute='_compute_application_statistics',
        readonly=True,
    )

    @api.depends_context(
        'uid', 'allowed_company_ids', 'company',
    )
    def _compute_application_statistics(self):
        statistics_by_partner = (
            self._compute_application_statistics_hook() or {}
        )
        sanitizer = self.env[
            'eh.list.statistics.mixin'
        ]._eh_sanitize_list_statistics
        for partner in self:
            partner.application_statistics = sanitizer(
                statistics_by_partner.get(partner.id, []),
            )

    def _compute_application_statistics_hook(self):
        return {partner.id: [] for partner in self}

    @api.model_create_multi
    def create(self, vals_list):
        for column, default in _REQUIRED_PARTNER_DEFAULTS:
            if column in self._fields:
                for vals in vals_list:
                    vals.setdefault(column, default)
        return super().create(vals_list)
