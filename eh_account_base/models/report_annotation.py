from odoo import _, api, fields, models
from odoo.exceptions import AccessError


class EhAccountReportAnnotation(models.Model):
    _name = 'eh.account.report.annotation'
    _description = "Dynamic report annotation"
    _order = 'create_date desc, id desc'

    report_code = fields.Char(required=True, index=True)
    line_id = fields.Char(
        required=True, index=True,
        help="Id of the report line the note attaches to "
             "(e.g. 'account-5', 'net_profit').",
    )
    expression_label = fields.Char(
        help="Column label to pin the note to a single cell; empty "
             "annotates the whole row.",
    )
    text = fields.Text(required=True)
    company_id = fields.Many2one(
        'res.company', required=True, index=True,
        default=lambda self: self.env.company,
    )

    @api.model_create_multi
    def create(self, vals_list):
        for vals in vals_list:
            if {'create_uid', 'create_date'} & set(vals):
                raise AccessError(_(
                    "An annotation's author and creation date are "
                    "server-managed."
                ))
        return super().create(vals_list)

    def write(self, vals):
        if {'create_uid', 'create_date'} & set(vals):
            raise AccessError(_(
                "An annotation's author and creation date are immutable."
            ))
        if (
            not self.env.su
            and not self.env.user.has_group(
                'eh_account_base.group_eh_manager'
            )
        ):
            raise AccessError(_(
                "Annotations are append-only for accounting users; only "
                "an accounting manager can correct one."
            ))
        return super().write(vals)

    def unlink(self):
        if (
            not self.env.su
            and not self.env.user.has_group(
                'eh_account_base.group_eh_manager'
            )
        ):
            raise AccessError(_(
                "Only an accounting manager can delete an annotation."
            ))
        return super().unlink()
