from odoo import _, api, fields, models
from odoo.exceptions import AccessError, ValidationError


class EhAccountReportCompanyVersion(models.Model):
    _name = 'eh.account.report.company.version'
    _description = "Accounting report company input version"
    _log_access = False

    company_id = fields.Many2one(
        'res.company', required=True, ondelete='cascade', index=True,
    )
    version = fields.Integer(required=True, default=0, readonly=True)

    _sql_constraints = [
        ('company_unique', 'unique(company_id)', 'Each company has one accounting report input version.'),
    ]


class EhAccountReportGlobalVersion(models.Model):
    _name = 'eh.account.report.global.version'
    _description = "Accounting report global input version"
    _log_access = False

    version = fields.Integer(required=True, default=0, readonly=True)


class ResCompany(models.Model):
    _inherit = 'res.company'

    eh_move_version = fields.Integer(
        string="Move Version Counter",
        compute='_compute_eh_move_version',
        readonly=True,
        help=(
            "Server-owned monotonic version of report-visible inputs, "
            "including ledger, master-data, configuration, currency-rate, "
            "and supported sub-ledger changes. Used by the ERP Heritage "
            "reporting cache to detect staleness. Do not edit manually."
        ),
    )

    def _compute_eh_move_version(self):
        if not self:
            return
        self.env.cr.execute(
            "SELECT to_regclass('eh_account_report_company_version'), "
            "to_regclass('eh_account_report_global_version')"
        )
        company_table, global_table = self.env.cr.fetchone()
        if not company_table or not global_table:
            for company in self:
                company.eh_move_version = 0
            return
        self.env.cr.execute(
            "SELECT company_id, version "
            "FROM eh_account_report_company_version WHERE company_id IN %s",
            (tuple(self.ids),),
        )
        local_versions = dict(self.env.cr.fetchall())
        self.env.cr.execute(
            "SELECT version FROM eh_account_report_global_version "
            "WHERE id = 1"
        )
        row = self.env.cr.fetchone()
        global_version = int(row[0]) if row else 0
        for company in self:
            company.eh_move_version = (
                global_version + int(local_versions.get(company.id, 0))
            )


    eh_gl_row_limit = fields.Integer(
        string="GL Row Limit",
        default=10000,
        help="Maximum row materialisation cap for row-driven reports.",
    )
    eh_expand_page_size = fields.Integer(
        string="Lazy Expand Page Size",
        default=80,
        help=(
            "Number of journal items fetched per page when an account "
            "line is expanded on demand in a dynamic report. Lower values "
            "feel snappier on huge accounts; higher values page less often."
        ),
    )
    eh_dashboard_lookback_days = fields.Integer(
        string="Dashboard Lookback (days)",
        default=180,
        help="History window scanned by the financial dashboard tiles.",
    )

    _sql_constraints = [
        ('positive_report_row_limit', 'CHECK (eh_gl_row_limit > 0)', 'GL Row Limit must be greater than zero.'),
        ('positive_expand_page_size', 'CHECK (eh_expand_page_size > 0)', 'Lazy Expand Page Size must be greater than zero.'),
        ('expand_page_within_row_limit', 'CHECK (eh_expand_page_size <= eh_gl_row_limit)', 'Lazy Expand Page Size cannot exceed GL Row Limit.'),
    ]

    @api.constrains('eh_gl_row_limit', 'eh_expand_page_size')
    def _check_eh_report_resource_limits(self):
        for company in self:
            if company.eh_gl_row_limit <= 0:
                raise ValidationError(_(
                    "GL Row Limit must be greater than zero.",
                ))
            if company.eh_expand_page_size <= 0:
                raise ValidationError(_(
                    "Lazy Expand Page Size must be greater than zero.",
                ))
            if company.eh_expand_page_size > company.eh_gl_row_limit:
                raise ValidationError(_(
                    "Lazy Expand Page Size cannot exceed GL Row Limit.",
                ))

    eh_forecast_default_horizon = fields.Integer(
        string="Default Forecast Horizon (months)",
        default=12,
    )
    eh_forecast_default_history_months = fields.Integer(
        string="Default Forecast History (months)",
        default=24,
    )

    eh_asset_default_useful_life_months = fields.Integer(
        string="Default Asset Useful Life (months)",
        default=60,
    )
    eh_lease_default_term_months = fields.Integer(
        string="Default Lease Term (months)",
        default=36,
    )

    eh_collections_grace_days = fields.Integer(
        string="Collections Grace Days",
        default=14,
    )

    eh_ap_invoice_ref_regex = fields.Char(
        string="AP Invoice Ref Regex",
        default=r'(?im)Invoice[:#\s]+([A-Z0-9\-]+)',
    )
    eh_ap_total_regex = fields.Char(
        string="AP Total Amount Regex",
        default=r'(?im)Total[:\s]+([0-9][0-9,\.]*)',
    )

    eh_sepa_dd_default_instrument = fields.Selection(
        [('CORE', "CORE (consumer)"),
         ('B2B', "B2B (business-to-business)")],
        string="Default SEPA DD Local Instrument",
        default='CORE',
    )

    eh_approval_material_change_pct = fields.Float(
        string="Approval Material Change %",
        default=10.0,
        help=(
            "If a request amount changes by more than this percentage "
            "after first approval, the workflow re-approves from step zero."
        ),
    )

    eh_pnl_finance_cost_account_ids = fields.Many2many(
        comodel_name='account.account',
        relation='eh_company_pnl_finance_cost_account_rel',
        column1='company_id',
        column2='account_id',
        string="Finance Cost Accounts",
        help=(
            "Expense accounts presented on the Finance Costs line of the "
            "by-function Profit and Loss. These are excluded from Operating "
            "Expenses so nothing is counted twice."
        ),
    )
    eh_cash_equivalent_account_ids = fields.Many2many(
        comodel_name='account.account',
        relation='eh_company_cash_equivalent_account_rel',
        column1='company_id',
        column2='account_id',
        string="Cash Equivalent Accounts",
        help=(
            "Accounts treated as cash equivalents on the Cash Flow "
            "Statement, alongside Bank and Cash accounts. Movements "
            "between cash and these accounts are presented as pure cash "
            "transfers (no activity), and their balances are included in "
            "the opening and closing cash position."
        ),
    )
    eh_pnl_tax_expense_account_ids = fields.Many2many(
        comodel_name='account.account',
        relation='eh_company_pnl_tax_expense_account_rel',
        column1='company_id',
        column2='account_id',
        string="Tax Expense Accounts",
        help=(
            "Expense accounts presented on the Tax Expense line of the "
            "by-function Profit and Loss. These are excluded from Operating "
            "Expenses so nothing is counted twice."
        ),
    )
    eh_pnl_deferred_tax_account_ids = fields.Many2many(
        comodel_name='account.account',
        relation='eh_company_pnl_deferred_tax_account_rel',
        column1='company_id',
        column2='account_id',
        string="Deferred Tax Accounts",
        help=(
            "Tax-expense accounts whose movement is deferred tax. On the "
            "by-function Profit and Loss the Tax Expense subtotal is split "
            "into a Current Tax line and a Deferred Tax line; these accounts "
            "form the Deferred Tax line, and the remaining Tax Expense "
            "accounts form the Current Tax line. Left empty, a single Tax "
            "Expense line is shown."
        ),
    )
    eh_cash_fx_revaluation_journal_id = fields.Many2one(
        comodel_name='account.journal',
        string="Cash Revaluation Journal",
        help=(
            "Additional journal whose cash-touching entries revalue cash "
            "held for exchange-rate changes, presented on the Effect of "
            "exchange rate changes on cash line of the Cash Flow Statement, "
            "alongside the standard exchange difference journal."
        ),
    )
    eh_cf_interest_paid_section = fields.Selection(
        [('operating', "Operating activities"),
         ('financing', "Financing activities")],
        string="Interest Paid Presentation",
        default='operating',
        help=(
            "Cash Flow Statement section carrying the Interest Paid "
            "disclosure line (IAS 7.31/7.33)."
        ),
    )
    eh_cf_interest_received_section = fields.Selection(
        [('operating', "Operating activities"),
         ('investing', "Investing activities")],
        string="Interest Received Presentation",
        default='operating',
        help=(
            "Cash Flow Statement section carrying the Interest Received "
            "disclosure line (IAS 7.31/7.33)."
        ),
    )
    eh_cf_dividends_paid_section = fields.Selection(
        [('financing', "Financing activities"),
         ('operating', "Operating activities")],
        string="Dividends Paid Presentation",
        default='financing',
        help=(
            "Cash Flow Statement section carrying the Dividends Paid "
            "disclosure line (IAS 7.31/7.34)."
        ),
    )
    eh_cf_dividends_received_section = fields.Selection(
        [('operating', "Operating activities"),
         ('investing', "Investing activities")],
        string="Dividends Received Presentation",
        default='operating',
        help=(
            "Cash Flow Statement section carrying the Dividends Received "
            "disclosure line (IAS 7.31/7.33)."
        ),
    )
    eh_cf_tax_fallback = fields.Boolean(
        string="Taxes Paid Fallback",
        default=False,
        help=(
            "Without any account tagged EH Income Tax Paid, show an Income "
            "Taxes Paid line on the Cash Flow Statement measured from cash "
            "settlements against the tax repartition target accounts. "
            "Includes indirect tax (VAT/GST) remittances; tag the income "
            "tax accounts instead for an exact line."
        ),
    )

    _EH_REPORT_CONFIG_FIELDS = frozenset({
        'eh_pnl_finance_cost_account_ids', 'eh_pnl_tax_expense_account_ids',
        'eh_pnl_deferred_tax_account_ids', 'eh_cash_equivalent_account_ids',
        'eh_cf_interest_paid_section', 'eh_cf_interest_received_section',
        'eh_cf_dividends_paid_section', 'eh_cf_dividends_received_section',
        'eh_cf_tax_fallback', 'eh_cash_fx_revaluation_journal_id',
        'eh_gl_row_limit', 'eh_expand_page_size', 'currency_id',
        'currency_exchange_journal_id',
        'income_currency_exchange_account_id',
        'expense_currency_exchange_account_id',
        'fiscalyear_last_day', 'fiscalyear_last_month',
        'account_fiscal_country_id', 'parent_id', 'partner_id',
        'active',
    })

    @api.model_create_multi
    def create(self, vals_list):
        if (
            any('eh_move_version' in vals for vals in vals_list)
            or self.env.context.get('default_eh_move_version')
        ):
            raise AccessError(_(
                "The report-input version counter is server-owned and "
                "cannot be supplied when creating a company."
            ))
        create_context = dict(self.env.context)
        create_context.pop('default_eh_move_version', None)
        create_self = self.with_context(create_context)
        companies = super(ResCompany, create_self).create(vals_list)
        companies._eh_bump_move_version(companies.ids)
        return companies

    def write(self, vals):
        if 'eh_move_version' in vals:
            raise AccessError(_(
                "The report-input version counter is server-owned and "
                "cannot be edited directly."
            ))
        commercial_projection_moves = self.env['account.move']
        if 'partner_id' in vals and self:
            commercial_projection_moves = self.env[
                'account.move'
            ].sudo().search([('company_id', 'in', self.ids)])
        moved_subtree_ids = set()
        if 'parent_id' in vals and self:
            moved_subtree_ids.update(self.sudo().with_context(
                active_test=False,
            ).search([
                ('id', 'child_of', self.ids),
            ]).ids)
        res = super().write(vals)
        if self._EH_REPORT_CONFIG_FIELDS.intersection(vals):
            bump_ids = set(self.ids)
            if 'parent_id' in vals:
                moved_subtree_ids.update(self.sudo().with_context(
                    active_test=False,
                ).search([
                    ('id', 'child_of', self.ids),
                ]).ids)
                bump_ids.update(moved_subtree_ids)
            self._eh_bump_move_version(bump_ids)
        if commercial_projection_moves:
            from .account_move import (
                _EH_COMMERCIAL_PROJECTION_REFRESH,
                _EH_COMMERCIAL_PROJECTION_REFRESH_CAPABILITY,
            )
            commercial_projection_moves.with_context(**{
                _EH_COMMERCIAL_PROJECTION_REFRESH:
                    _EH_COMMERCIAL_PROJECTION_REFRESH_CAPABILITY,
            })._eh_refresh_commercial_projection()
        return res

    @api.model
    @api.private
    def _eh_bump_move_version(self, company_ids):
        ids = tuple(sorted({int(company_id) for company_id in company_ids}))
        if not ids:
            return
        self.env.cr.execute(
            "SELECT to_regclass('eh_account_report_company_version')"
        )
        if not self.env.cr.fetchone()[0]:
            return
        self.env.cr.execute(
            "INSERT INTO eh_account_report_company_version "
            "(company_id, version) "
            "SELECT id, 1 FROM res_company WHERE id IN %s "
            "ON CONFLICT (company_id) DO UPDATE SET version = "
            "eh_account_report_company_version.version + 1",
            (ids,),
        )
        self.env['res.company'].browse(ids).invalidate_recordset(
            ['eh_move_version'],
        )

    @api.model
    @api.private
    def _eh_bump_global_report_version(self):
        self.env.cr.execute(
            "SELECT to_regclass('eh_account_report_global_version')"
        )
        if not self.env.cr.fetchone()[0]:
            return
        self.env.cr.execute(
            "INSERT INTO eh_account_report_global_version (id, version) "
            "VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET version = "
            "eh_account_report_global_version.version + 1"
        )
        self.sudo().with_context(active_test=False).search([]).invalidate_recordset(
            ['eh_move_version'],
        )
