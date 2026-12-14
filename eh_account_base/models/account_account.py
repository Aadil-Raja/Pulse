from odoo import api, models


class AccountAccount(models.Model):
    _inherit = 'account.account'

    _EH_FIGURE_FIELDS = frozenset({
        'code', 'code_store', 'code_mapping_ids', 'name', 'account_type',
        'group_id', 'tag_ids', 'reconcile', 'company_ids', 'company_id',
        'active', 'deprecated',
    })

    def _eh_owning_company_ids(self):
        authoritative_accounts = self.sudo()
        if 'company_ids' in self._fields:
            owner_ids = set(authoritative_accounts.mapped('company_ids.id'))
        else:
            owner_ids = set(authoritative_accounts.mapped('company_id.id'))
        if not owner_ids:
            return set()
        return set(self.env['res.company'].sudo().with_context(
            active_test=False,
        ).search([
            ('id', 'child_of', tuple(sorted(owner_ids))),
        ]).ids)

    @api.model_create_multi
    def create(self, vals_list):
        accounts = super().create(vals_list)
        company_ids = accounts._eh_owning_company_ids()
        if company_ids:
            self.env['res.company'].sudo()._eh_bump_move_version(company_ids)
        return accounts

    def write(self, vals):
        company_ids = (
            self._eh_owning_company_ids()
            if self._EH_FIGURE_FIELDS.intersection(vals) else set()
        )
        res = super().write(vals)
        if self and self._EH_FIGURE_FIELDS.intersection(vals):
            company_ids.update(self._eh_owning_company_ids())
            self.env['res.company'].sudo()._eh_bump_move_version(company_ids)
        return res
