from collections import defaultdict

from odoo import _, api, fields, models
from odoo.tools import SQL
from odoo.tools.translate import LazyTranslate

from odoo.addons.eh_account_base.tools.sql_builder import MoveLineQuery

_lt = LazyTranslate(__name__)


class EhCashFlowHandler(models.AbstractModel):
    _name = 'eh.account.dynamic.report.handler.cash_flow'
    _inherit = 'eh.account.dynamic.report.handler.sectioned'
    _description = "Cash Flow Statement report handler"

    REPORT_CODE = 'cash_flow'
    REPORT_NAME = _lt("Cash Flow Statement")

    CASH_TYPES = ('asset_cash',)

    OPERATING_TYPES = (
        'income', 'income_other',
        'expense', 'expense_other', 'expense_depreciation',
        'expense_direct_cost',
        'asset_receivable', 'liability_payable',
        'asset_current', 'asset_prepayments', 'liability_current',
    )
    INVESTING_TYPES = (
        'asset_fixed', 'asset_non_current',
    )
    FINANCING_TYPES = (
        'liability_non_current', 'liability_credit_card',
        'equity', 'equity_unaffected',
    )

    PL_TYPES = (
        'income', 'income_other',
        'expense', 'expense_other', 'expense_depreciation',
        'expense_direct_cost',
    )
    WC_TYPES = (
        'asset_receivable', 'liability_payable',
        'asset_current', 'asset_prepayments', 'liability_current',
    )


    NONCASH_ORDER = (
        'depreciation', 'impairment', 'provisions', 'fx', 'fair_value',
    )
    NONCASH_TAG_XMLIDS = {
        'depreciation':
            'eh_account_dynamic_reports.account_tag_noncash_depreciation',
        'impairment':
            'eh_account_dynamic_reports.account_tag_noncash_impairment',
        'provisions':
            'eh_account_dynamic_reports.account_tag_noncash_provisions',
        'fx': 'eh_account_dynamic_reports.account_tag_noncash_fx',
        'fair_value':
            'eh_account_dynamic_reports.account_tag_noncash_fair_value',
    }

    DISCLOSURE_ORDER = (
        'interest_paid', 'interest_received',
        'dividends_paid', 'dividends_received', 'income_tax_paid',
    )
    DISCLOSURE_TAG_XMLIDS = {
        'interest_paid':
            'eh_account_dynamic_reports.account_tag_interest_paid',
        'interest_received':
            'eh_account_dynamic_reports.account_tag_interest_received',
        'dividends_paid':
            'eh_account_dynamic_reports.account_tag_dividends_paid',
        'dividends_received':
            'eh_account_dynamic_reports.account_tag_dividends_received',
        'income_tax_paid':
            'eh_account_dynamic_reports.account_tag_income_tax_paid',
    }
    DISCLOSURE_POLICY = {
        'interest_paid': (
            'operating', ('operating', 'financing'),
            'eh_cf_interest_paid_section'),
        'interest_received': (
            'operating', ('operating', 'investing'),
            'eh_cf_interest_received_section'),
        'dividends_paid': (
            'financing', ('financing', 'operating'),
            'eh_cf_dividends_paid_section'),
        'dividends_received': (
            'operating', ('operating', 'investing'),
            'eh_cf_dividends_received_section'),
        'income_tax_paid': ('operating', ('operating',), None),
    }

    @api.model
    def _get_account_type_labels(self):
        return {
            'income': _("Income"),
            'income_other': _("Other Income"),
            'expense': _("Expenses"),
            'expense_other': _("Other Expenses"),
            'expense_depreciation': _("Depreciation"),
            'expense_direct_cost': _("Direct Costs"),
            'asset_receivable': _("Receivables"),
            'liability_payable': _("Payables"),
            'asset_current': _("Other Current Assets"),
            'liability_current': _("Other Current Liabilities"),
            'asset_fixed': _("Fixed Assets"),
            'asset_non_current': _("Non Current Assets"),
            'asset_prepayments': _("Prepayments"),
            'liability_non_current': _("Long Term Liabilities"),
            'liability_credit_card': _("Credit Cards"),
            'equity': _("Equity"),
            'equity_unaffected': _("Current Year Earnings"),
        }

    @api.model
    def compute(self, options):
        date_from = self._extract_date(options, 'date_from')
        date_to = self._extract_date(options, 'date_to')
        company_ids = options.get('company_ids') or [self.env.company.id]
        posted_only = bool(options.get('posted_only', True))
        show_zero = bool(options.get('show_zero', False))
        currency = self._eh_monetary_currency(
            options=options, company_ids=company_ids,
        )
        method = (options.get('cash_flow_method') or 'direct').lower()
        if method not in ('direct', 'indirect'):
            method = 'direct'

        equivalent_ids = self._get_cash_equivalent_ids(company_ids)
        cash_move_ids = self._fetch_cash_active_move_ids(
            company_ids=company_ids,
            date_from=date_from, date_to=date_to,
            posted_only=posted_only, options=options,
            equivalent_ids=equivalent_ids,
        )
        fx_effect = 0.0
        if method == 'direct':
            fx_effect, fx_move_ids, fx_account_ids = self._fetch_fx_effect(
                company_ids=company_ids,
                date_from=date_from, date_to=date_to,
                posted_only=posted_only, options=options,
                equivalent_ids=equivalent_ids,
                currency=currency,
            )
            if fx_move_ids:
                fx_move_set = set(fx_move_ids)
                cash_move_ids = [
                    m for m in cash_move_ids if m not in fx_move_set
                ]
        else:
            fx_account_ids = []
        reconciled = bool(options.get('cash_flow_reconciled'))
        if not cash_move_ids:
            impacts_by_type = {}
        elif method == 'direct' and reconciled:
            impacts_by_type = self._fetch_cash_impacts_reconciled(
                move_ids=cash_move_ids,
                company_ids=company_ids,
                posted_only=posted_only, options=options,
                equivalent_ids=equivalent_ids,
                cutoff_date=date_to,
                currency=currency,
                excluded_account_ids=fx_account_ids,
            )
        else:
            impacts_by_type = self._fetch_cash_impacts(
                move_ids=cash_move_ids,
                company_ids=company_ids,
                posted_only=posted_only, options=options,
                equivalent_ids=equivalent_ids,
                excluded_account_ids=fx_account_ids,
            )

        disclosure_accounts, fallback_items = (
            self._resolve_disclosure_accounts(company_ids, options))
        policy = self._resolve_disclosure_policy(options, company_ids)
        disclosures = self._fetch_disclosure_flows(
            cash_move_ids=cash_move_ids, company_ids=company_ids,
            posted_only=posted_only, options=options,
            disclosure_accounts=disclosure_accounts,
            fallback_items=fallback_items,
            currency=currency,
        )
        if method == 'indirect' and fallback_items:
            for item in fallback_items:
                disclosures.pop(item, None)
                disclosure_accounts.pop(item, None)
        for data in disclosures.values():
            for acc_type, amount in data['by_type'].items():
                impacts_by_type[acc_type] = (
                    impacts_by_type.get(acc_type, 0.0) - amount)
        disclosure_rows = {'operating': [], 'investing': [], 'financing': []}
        for item in self.DISCLOSURE_ORDER:
            data = disclosures.get(item)
            if not data:
                continue
            disclosure_rows[policy[item]].append((item, data['total']))

        investing_total = self._eh_round_monetary(
            self._sum_types(impacts_by_type, self.INVESTING_TYPES)
            + sum(a for _item, a in disclosure_rows['investing']),
            currency=currency,
        )
        financing_total = self._eh_round_monetary(
            self._sum_types(impacts_by_type, self.FINANCING_TYPES)
            + sum(a for _item, a in disclosure_rows['financing']),
            currency=currency,
        )

        if method == 'indirect':
            indirect_breakdown = self._compute_indirect_operating(
                company_ids=company_ids,
                date_from=date_from, date_to=date_to,
                posted_only=posted_only, options=options,
                cash_move_ids=cash_move_ids,
                equivalent_ids=equivalent_ids,
                disclosure_accounts=disclosure_accounts,
                operating_disclosures=disclosure_rows['operating'],
                currency=currency,
            )
            operating_total = self._eh_round_monetary(
                indirect_breakdown['total'], currency=currency,
            )
        else:
            indirect_breakdown = None
            operating_total = self._eh_round_monetary(
                self._sum_types(impacts_by_type, self.OPERATING_TYPES)
                + sum(a for _item, a in disclosure_rows['operating']),
                currency=currency,
            )
        net_change = self._eh_round_monetary(
            operating_total + investing_total + financing_total,
            currency=currency,
        )

        opening_cash = self._eh_round_monetary(
            self._fetch_cash_balance(
                company_ids=company_ids,
                cutoff_date=date_from, posted_only=posted_only, before=True,
                equivalent_ids=equivalent_ids, options=options,
            ),
            currency=currency,
        )
        closing_cash = self._eh_round_monetary(
            self._fetch_cash_balance(
                company_ids=company_ids,
                cutoff_date=date_to, posted_only=posted_only, before=False,
                equivalent_ids=equivalent_ids, options=options,
            ),
            currency=currency,
        )
        balance_check = self._eh_round_monetary(
            closing_cash - opening_cash - net_change - fx_effect,
            currency=currency,
        )

        lines = []
        if method == 'indirect':
            lines.extend(self._render_indirect_operating_section(
                indirect_breakdown, operating_total, show_zero,
                currency=currency,
            ))
        else:
            lines.extend(self._render_section(
                _("Operating Activities"), 'operating',
                self.OPERATING_TYPES, impacts_by_type,
                section_total=operating_total, show_zero=show_zero,
                extra_rows=disclosure_rows['operating'],
                currency=currency,
            ))
        lines.extend(self._render_section(
            _("Investing Activities"), 'investing',
            self.INVESTING_TYPES, impacts_by_type,
            section_total=investing_total, show_zero=show_zero,
            extra_rows=disclosure_rows['investing'],
            currency=currency,
        ))
        lines.extend(self._render_section(
            _("Financing Activities"), 'financing',
            self.FINANCING_TYPES, impacts_by_type,
            section_total=financing_total, show_zero=show_zero,
            extra_rows=disclosure_rows['financing'],
            currency=currency,
        ))
        lines.append(self._computed_line(
            'net_change_in_cash', _("Net Change in Cash"),
            net_change, kind='net_change', currency=currency,
        ))
        if not self._eh_is_zero_monetary(fx_effect, currency=currency):
            lines.append(self._computed_line(
                'fx_effect_on_cash',
                _("Effect of exchange rate changes on cash"),
                fx_effect, kind='fx_effect', currency=currency,
            ))
        lines.append(self._computed_line(
            'opening_cash_balance', _("Opening Cash Balance"),
            opening_cash, kind='cash_balance', currency=currency,
        ))
        lines.append(self._computed_line(
            'closing_cash_balance', _("Closing Cash Balance"),
            closing_cash, kind='cash_balance', currency=currency,
        ))
        lines.append(self._computed_line(
            'cash_balance_check', _("Balance Check"),
            balance_check, kind='balance_check', currency=currency,
        ))
        register_lines, register_total = self._render_noncash_register(
            company_ids, date_from, date_to, currency=currency,
        )
        if register_lines:
            lines.extend(register_lines)

        totals = {
            'operating': operating_total,
            'investing': investing_total,
            'financing': financing_total,
            'net_change_in_cash': net_change,
            'opening_cash_balance': opening_cash,
            'closing_cash_balance': closing_cash,
            'balance_check': balance_check,
        }
        if not self._eh_is_zero_monetary(fx_effect, currency=currency):
            totals['fx_effect_on_cash'] = fx_effect
        if disclosures:
            totals['disclosures'] = {
                item: data['total'] for item, data in disclosures.items()
            }
        if register_lines:
            totals['noncash_register'] = register_total
        if indirect_breakdown is not None:
            totals['cash_generated_from_operations'] = (
                indirect_breakdown['cgo'])
        return {
            'columns': self._build_two_column_layout(),
            'lines': lines,
            'totals': totals,
            'generated_at': fields.Datetime.now().isoformat(),
            'meta': {
                'report_code': self.REPORT_CODE,
                'date_from': self._iso_date(date_from),
                'date_to': self._iso_date(date_to),
                'company_ids': sorted(int(c) for c in company_ids),
                'posted_only': posted_only,
                'show_zero': show_zero,
                'total_figure_types': {
                    key: 'monetary' for key in totals
                },
                'method': method,
                'reconciled': reconciled,
                'disclosure_policy': dict(policy),
            },
        }


    def _get_cash_equivalent_ids(self, company_ids):
        companies = self.env['res.company'].sudo().browse(
            [int(c) for c in company_ids])
        return tuple(
            companies.mapped('eh_cash_equivalent_account_ids').ids)

    def _apply_cash_account_filter(self, query, equivalent_ids):
        if equivalent_ids:
            query.join_account()
            query.where_raw(SQL(
                "(acc.account_type IN %s OR aml.account_id IN %s)",
                tuple(self.CASH_TYPES), tuple(equivalent_ids),
            ))
        else:
            query.where_account_types(self.CASH_TYPES)
        return query

    def _apply_cash_side_common_filters(self, query, options):
        cash_options = {}
        if (options or {}).get('journal_ids'):
            cash_options['journal_ids'] = options['journal_ids']
        self.apply_common_filters(query, cash_options)

    def _fetch_cash_active_move_ids(
        self, company_ids, date_from, date_to, posted_only, options,
        equivalent_ids=(),
    ):
        query = MoveLineQuery(self.env, company_ids=company_ids)
        query.where_date_range(date_from=date_from, date_to=date_to)
        self._apply_cash_account_filter(query, equivalent_ids)
        if posted_only:
            query.where_posted_only()
        self._apply_cash_side_common_filters(query, options)
        query.select_field('move_id')
        query.group_by('move_id')
        return [r['move_id'] for r in query.execute()]

    def _fetch_fx_effect(
        self, company_ids, date_from, date_to, posted_only, options,
        equivalent_ids=(), currency=None,
    ):
        currency = currency or self._eh_monetary_currency(
            options=options, company_ids=company_ids,
        )
        companies = self.env['res.company'].sudo().browse(
            [int(c) for c in company_ids])
        fx_journal_ids = []
        if 'currency_exchange_journal_id' in companies._fields:
            fx_journal_ids += companies.mapped(
                'currency_exchange_journal_id').ids
        if 'eh_cash_fx_revaluation_journal_id' in companies._fields:
            fx_journal_ids += companies.mapped(
                'eh_cash_fx_revaluation_journal_id').ids
        fx_journal_ids = list(dict.fromkeys(fx_journal_ids))

        fx_account_ids = []
        for fname in ('income_currency_exchange_account_id',
                      'expense_currency_exchange_account_id'):
            if fname in companies._fields:
                fx_account_ids += companies.mapped(fname).ids
        fx_account_ids = list(dict.fromkeys(fx_account_ids))

        if not fx_journal_ids and not fx_account_ids:
            return 0.0, [], []

        full_fx_move_ids = set()
        if fx_journal_ids:
            full_fx_move_ids |= set(self._fetch_fx_move_ids_by_predicate(
                company_ids=company_ids,
                date_from=date_from, date_to=date_to,
                posted_only=posted_only, options=options,
                equivalent_ids=equivalent_ids,
                predicate=SQL(
                    "aml.journal_id = ANY(%s)", list(fx_journal_ids)),
            ))
        counterpart_fx_move_ids = set()
        if fx_account_ids:
            counterpart_fx_move_ids |= set(
                self._fetch_fx_move_ids_by_predicate(
                company_ids=company_ids,
                date_from=date_from, date_to=date_to,
                posted_only=posted_only, options=options,
                equivalent_ids=equivalent_ids,
                predicate=SQL(
                    "aml.move_id IN ("
                    "SELECT move_id FROM account_move_line "
                    "WHERE account_id = ANY(%s))",
                    list(fx_account_ids),
                ),
            ))
        partial_fx_move_ids = (
            counterpart_fx_move_ids - full_fx_move_ids)
        if not full_fx_move_ids and not partial_fx_move_ids:
            return 0.0, [], fx_account_ids

        fx_effect = 0.0
        if full_fx_move_ids:
            query = MoveLineQuery(self.env, company_ids=company_ids)
            query.where_date_range(date_from=date_from, date_to=date_to)
            self._apply_cash_account_filter(query, equivalent_ids)
            if posted_only:
                query.where_posted_only()
            query.where_raw(SQL(
                "aml.move_id = ANY(%s)", list(full_fx_move_ids)))
            self._apply_cash_side_common_filters(query, options)
            query.select(SQL("SUM(aml.balance)"), 'fx_balance')
            rows = query.execute()
            fx_effect += sum(
                float(row['fx_balance'] or 0.0) for row in rows)
        if partial_fx_move_ids:
            query = MoveLineQuery(self.env, company_ids=company_ids)
            query.where_date_range(date_from=date_from, date_to=date_to)
            if posted_only:
                query.where_posted_only()
            query.where_raw(SQL(
                "aml.move_id = ANY(%s)", list(partial_fx_move_ids)))
            query.where_raw(SQL(
                "aml.account_id = ANY(%s)", list(fx_account_ids)))
            self._apply_cash_side_common_filters(query, options)
            query.select(SQL("SUM(-aml.balance)"), 'fx_balance')
            rows = query.execute()
            fx_effect += sum(
                float(row['fx_balance'] or 0.0) for row in rows)
        return (
            self._eh_round_monetary(fx_effect, currency=currency),
            sorted(full_fx_move_ids),
            fx_account_ids,
        )

    def _fetch_fx_move_ids_by_predicate(
        self, company_ids, date_from, date_to, posted_only, options,
        equivalent_ids, predicate,
    ):
        query = MoveLineQuery(self.env, company_ids=company_ids)
        query.where_date_range(date_from=date_from, date_to=date_to)
        self._apply_cash_account_filter(query, equivalent_ids)
        if posted_only:
            query.where_posted_only()
        query.where_raw(predicate)
        self._apply_cash_side_common_filters(query, options)
        query.select_field('move_id')
        query.group_by('move_id')
        return [r['move_id'] for r in query.execute()]

    def _fetch_cash_impacts(
        self, move_ids, company_ids, posted_only, options,
        equivalent_ids=(), excluded_account_ids=(),
    ):
        if not move_ids:
            return {}
        query = MoveLineQuery(self.env, company_ids=company_ids)
        if posted_only:
            query.where_posted_only()
        query.join_account()
        if equivalent_ids:
            query.where_raw(SQL(
                "(acc.account_type NOT IN %s AND aml.account_id NOT IN %s)",
                tuple(self.CASH_TYPES), tuple(equivalent_ids),
            ))
        else:
            query.where_raw(SQL("acc.account_type != %s", 'asset_cash'))
        query.where_raw(SQL("aml.move_id = ANY(%s)", list(move_ids)))
        if excluded_account_ids:
            query.where_raw(SQL(
                "aml.account_id != ALL(%s)", list(excluded_account_ids)))
        self.apply_common_filters(query, options)

        query.select_account_field('account_type', alias='account_type')
        query.select(SQL("SUM(-aml.balance)"), 'cash_impact')
        query.group_by(SQL("acc.account_type"))

        rows = query.execute()
        return {
            r['account_type']: float(r['cash_impact'] or 0.0)
            for r in rows
        }


    NON_OPERATING_COUNTERPART = ('asset_cash', 'asset_receivable',
                                 'liability_payable')

    def _fetch_cash_impacts_reconciled(
        self, move_ids, company_ids, posted_only, options,
        equivalent_ids=(), cutoff_date=None, currency=None,
        excluded_account_ids=(),
    ):
        currency = currency or self._eh_monetary_currency(
            options=options, company_ids=company_ids,
        )
        line_query = MoveLineQuery(self.env, company_ids=company_ids)
        line_query.join_account()
        line_query.where_raw(SQL(
            "aml.move_id = ANY(%s)", list(move_ids)))
        line_query.where_raw(SQL("acc.account_type != %s", 'asset_cash'))
        if equivalent_ids:
            line_query.where_raw(SQL(
                "aml.account_id != ALL(%s)", list(equivalent_ids)))
        if excluded_account_ids:
            line_query.where_raw(SQL(
                "aml.account_id != ALL(%s)",
                list(excluded_account_ids),
            ))
        if posted_only:
            line_query.where_posted_only()
        if options.get('journal_ids'):
            line_query.where_raw(SQL(
                "aml.journal_id = ANY(%s)",
                list(options['journal_ids']),
            ))
        line_query.select_field('id', alias='aml_id')
        line_ids = [row['aml_id'] for row in line_query.execute()]
        line_id_set = set(line_ids)
        lines = self.env['account.move.line'].browse(line_ids)

        partials_by_line = defaultdict(list)
        activity_by_move = defaultdict(list)
        if line_ids:
            partial_where = SQL(
                "(debit_move_id = ANY(%s) OR credit_move_id = ANY(%s))",
                line_ids, line_ids,
            )
            if cutoff_date:
                partial_where = SQL(
                    "%s AND (max_date IS NULL OR max_date <= %s)",
                    partial_where, cutoff_date,
                )
            self.env.cr.execute(SQL(
                "SELECT id FROM account_partial_reconcile WHERE %s",
                partial_where,
            ))
            partials = self.env['account.partial.reconcile'].browse(
                [row[0] for row in self.env.cr.fetchall()])
            counterpart_move_ids = set()
            for partial in partials:
                debit_id = partial.debit_move_id.id
                credit_id = partial.credit_move_id.id
                if debit_id in line_id_set:
                    partials_by_line[debit_id].append(partial)
                    counterpart_move_ids.add(
                        partial.credit_move_id.move_id.id)
                if credit_id in line_id_set:
                    partials_by_line[credit_id].append(partial)
                    counterpart_move_ids.add(
                        partial.debit_move_id.move_id.id)
            if counterpart_move_ids:
                activity_query = MoveLineQuery(
                    self.env, company_ids=company_ids)
                activity_query.where_raw(SQL(
                    "aml.move_id = ANY(%s)", list(counterpart_move_ids)))
                activity_query.select_field('id', alias='aml_id')
                activity_lines = self.env['account.move.line'].browse([
                    row['aml_id'] for row in activity_query.execute()
                ])
                for activity_line in activity_lines:
                    activity_by_move[
                        activity_line.move_id.id].append(activity_line)

        activity_filters = self._resolve_activity_filters(options)
        impacts = defaultdict(float)
        for line in lines:
            cash_impact = -line.balance
            account_type = line.account_id.account_type
            if account_type in ('asset_receivable', 'liability_payable'):
                distribution = self._trace_reconciled_types(
                    line, activity_filters, cutoff_date=cutoff_date,
                    partials=partials_by_line.get(line.id, ()),
                    activity_by_move=activity_by_move,
                )
                if distribution is not None:
                    for traced_type, fraction in distribution.items():
                        impacts[traced_type] += cash_impact * fraction
                elif self._activity_line_matches_filters(
                        line, activity_filters):
                    impacts[account_type] += cash_impact
            elif self._activity_line_matches_filters(line, activity_filters):
                impacts[account_type] += cash_impact
        return {
            account_type: self._eh_round_monetary(
                amount, currency=currency,
            )
            for account_type, amount in impacts.items()
        }

    def _resolve_activity_filters(self, options):
        options = options or {}
        plan_ids = tuple(int(i) for i in (
            options.get('analytic_plan_ids') or ()))
        plan_account_ids = None
        if plan_ids:
            self.env.cr.execute(
                "SELECT id FROM account_analytic_account WHERE plan_id IN %s",
                (plan_ids,),
            )
            plan_account_ids = frozenset(
                row[0] for row in self.env.cr.fetchall())
        return {
            'account_ids': frozenset(
                int(i) for i in (options.get('account_ids') or ())),
            'account_type_ids': frozenset(
                options.get('account_type_ids') or ()),
            'partner_ids': frozenset(
                int(i) for i in (options.get('partner_ids') or ())),
            'analytic_account_ids': frozenset(
                int(i) for i in (
                    options.get('analytic_account_ids') or ())),
            'analytic_plan_account_ids': plan_account_ids,
        }

    @staticmethod
    def _analytic_distribution_account_ids(line):
        account_ids = set()
        for key in (line.analytic_distribution or {}):
            for token in str(key).split(','):
                token = token.strip()
                if token.isdigit():
                    account_ids.add(int(token))
        return account_ids

    def _activity_line_matches_filters(self, line, filters):
        if (filters['account_ids']
                and line.account_id.id not in filters['account_ids']):
            return False
        if (filters['account_type_ids']
                and line.account_id.account_type
                not in filters['account_type_ids']):
            return False
        if (filters['partner_ids']
                and line.partner_id.id not in filters['partner_ids']):
            return False

        analytic_ids = filters['analytic_account_ids']
        plan_account_ids = filters['analytic_plan_account_ids']
        if analytic_ids or plan_account_ids is not None:
            line_analytic_ids = self._analytic_distribution_account_ids(line)
            if (analytic_ids
                    and not line_analytic_ids.intersection(analytic_ids)):
                return False
            if (plan_account_ids is not None
                    and not line_analytic_ids.intersection(plan_account_ids)):
                return False
        return True

    def _trace_reconciled_types(
        self, ar_ap_line, activity_filters=None, cutoff_date=None,
        partials=None, activity_by_move=None,
    ):
        if activity_filters is None:
            activity_filters = self._resolve_activity_filters({})
        if partials is None:
            partials = (
                ar_ap_line.matched_debit_ids
                | ar_ap_line.matched_credit_ids)
            if cutoff_date:
                partials = partials.filtered(
                    lambda partial: (
                        not partial.max_date
                        or partial.max_date <= cutoff_date
                    )
                )
        if not partials:
            return None

        line_amount = abs(float(ar_ap_line.balance or 0.0))
        if not line_amount:
            return None

        type_amounts = defaultdict(float)
        remaining_amount = line_amount
        traced_amount = 0.0
        has_amount = False
        partials = sorted(partials, key=lambda partial: partial.id)
        for partial in partials:
            partial_amount = min(
                abs(float(partial.amount or 0.0)), remaining_amount)
            if not partial_amount:
                continue
            has_amount = True
            remaining_amount -= partial_amount

            if partial.debit_move_id == ar_ap_line:
                counterpart = partial.credit_move_id
            elif partial.credit_move_id == ar_ap_line:
                counterpart = partial.debit_move_id
            else:
                continue
            if activity_by_move is None:
                candidate_lines = counterpart.move_id.line_ids
            else:
                candidate_lines = activity_by_move.get(
                    counterpart.move_id.id, ())
            activity = [
                line for line in candidate_lines
                if line.account_id.account_type
                not in self.NON_OPERATING_COUNTERPART
            ]
            weighted_activity = [
                (activity_line, abs(float(activity_line.balance or 0.0)))
                for activity_line in activity
                if activity_line.balance
            ]
            activity_total = sum(
                weight for _activity_line, weight in weighted_activity)
            if not activity_total:
                continue
            traced_amount += partial_amount
            for activity_line, weight in weighted_activity:
                if self._activity_line_matches_filters(
                        activity_line, activity_filters):
                    type_amounts[
                        activity_line.account_id.account_type
                    ] += partial_amount * weight / activity_total

        if not has_amount:
            return None

        fallback_amount = max(line_amount - traced_amount, 0.0)
        if (fallback_amount
                and self._activity_line_matches_filters(
                    ar_ap_line, activity_filters)):
            type_amounts[
                ar_ap_line.account_id.account_type] += fallback_amount
        return {
            account_type: amount / line_amount
            for account_type, amount in type_amounts.items()
        }

    def _fetch_cash_balance(
        self, company_ids, cutoff_date, posted_only, before,
        equivalent_ids=(), options=None,
    ):
        query = MoveLineQuery(self.env, company_ids=company_ids)
        self._apply_cash_account_filter(query, equivalent_ids)
        if posted_only:
            query.where_posted_only()
        if before:
            query.where_raw(SQL("aml.date < %s", cutoff_date))
        else:
            query.where_date_range(date_to=cutoff_date)
        self._apply_cash_side_common_filters(query, options or {})
        query.select(SQL("COALESCE(SUM(aml.balance), 0)"), 'balance')
        rows = query.execute()
        if not rows:
            return 0.0
        return float(rows[0].get('balance') or 0.0)

    @staticmethod
    def _sum_types(impacts_by_type, types):
        return sum(impacts_by_type.get(t, 0.0) for t in types)

    def _render_section(
        self, name, section_id, types, impacts_by_type,
        section_total, show_zero, extra_rows=None, currency=None,
    ):
        currency = currency or self._eh_monetary_currency()
        lines = [self._section_header_line(name, section_id)]
        type_labels = self._get_account_type_labels()
        for t in types:
            amount = self._eh_round_monetary(
                impacts_by_type.get(t, 0.0), currency=currency,
            )
            if not show_zero and self._eh_is_zero_monetary(
                    amount, currency=currency):
                continue
            label = type_labels.get(t, t.replace('_', ' ').title())
            lines.append({
                'id': "section-%s-line-%s" % (section_id, t),
                'name': label,
                'level': 1,
                'columns': [
                    {'expression_label': 'amount', 'value': amount},
                ],
                'unfoldable': False,
                'meta': {
                    'kind': 'section_line',
                    'section_id': section_id,
                    'account_type': t,
                },
            })
        for item, amount in (extra_rows or []):
            line = self._disclosure_line(
                item, amount, section_id, currency=currency,
            )
            if line is not None and (
                show_zero or not self._eh_is_zero_monetary(
                    line['columns'][0]['value'], currency=currency,
                )
            ):
                lines.append(line)
        lines.append(self._section_total_line(
            _("Total %s") % name, section_total, section_id=section_id,
            currency=currency,
        ))
        return lines


    @api.model
    def _get_disclosure_labels(self):
        return {
            'interest_paid': _("Interest paid"),
            'interest_received': _("Interest received"),
            'dividends_paid': _("Dividends paid"),
            'dividends_received': _("Dividends received"),
            'income_tax_paid': _("Income taxes paid"),
        }

    def _disclosure_line(self, item, amount, section_id, currency=None):
        labels = self._get_disclosure_labels()
        if item not in labels:
            return None
        currency = currency or self._eh_monetary_currency()
        return {
            'id': "disclosure-%s" % item,
            'name': labels[item],
            'level': 1,
            'columns': [
                {
                    'expression_label': 'amount',
                    'value': self._eh_round_monetary(
                        amount, currency=currency,
                    ),
                },
            ],
            'unfoldable': False,
            'meta': {
                'kind': 'disclosure_line',
                'section_id': section_id,
                'item': item,
            },
        }

    def _tagged_account_ids(self, xmlid):
        tag = self.env.ref(xmlid, raise_if_not_found=False)
        if not tag:
            return []
        return self.env['account.account'].sudo().search(
            [('tag_ids', 'in', tag.ids)]).ids

    def _tax_authority_account_ids(self, company_ids):
        if 'account.tax.repartition.line' not in self.env:
            return []
        Repartition = self.env['account.tax.repartition.line'].sudo()
        domain = [('account_id', '!=', False)]
        if 'company_id' in Repartition._fields:
            domain.append(('company_id', 'in', [int(c) for c in company_ids]))
        return list(set(Repartition.search(domain).mapped('account_id').ids))

    def _income_tax_fallback_enabled(self, options, company_ids):
        requested = (options or {}).get('cf_income_tax_fallback')
        if requested is not None:
            return bool(requested)
        companies = self.env['res.company'].sudo().browse(
            [int(c) for c in company_ids])
        if 'eh_cf_tax_fallback' in companies._fields:
            return any(companies.mapped('eh_cf_tax_fallback'))
        return False

    def _resolve_disclosure_accounts(self, company_ids, options=None):
        accounts = {}
        fallback_items = set()
        for item in self.DISCLOSURE_ORDER:
            ids = self._tagged_account_ids(self.DISCLOSURE_TAG_XMLIDS[item])
            if (item == 'income_tax_paid' and not ids
                    and self._income_tax_fallback_enabled(
                        options, company_ids)):
                ids = self._tax_authority_account_ids(company_ids)
                if ids:
                    fallback_items.add(item)
            if ids:
                accounts[item] = ids
        return accounts, fallback_items

    def _resolve_disclosure_policy(self, options, company_ids):
        primary_company_id = (options or {}).get('primary_company_id')
        fallback_company_id = company_ids[0] if company_ids else self.env.company.id
        company = self.env['res.company'].sudo().browse(
            int(primary_company_id or fallback_company_id)
        )
        policy = {}
        for item, (default, allowed, field_name) in (
                self.DISCLOSURE_POLICY.items()):
            section = default
            if field_name and field_name in company._fields:
                configured = company[field_name]
                if configured in allowed:
                    section = configured
            requested = (options or {}).get('cf_%s_section' % item)
            if requested in allowed:
                section = requested
            policy[item] = section
        return policy

    def _fetch_disclosure_flows(
        self, cash_move_ids, company_ids, posted_only, options,
        disclosure_accounts, fallback_items=(), currency=None,
    ):
        currency = currency or self._eh_monetary_currency(
            options=options, company_ids=company_ids,
        )
        flows = {}
        if not cash_move_ids:
            return flows
        for item in self.DISCLOSURE_ORDER:
            account_ids = disclosure_accounts.get(item)
            if not account_ids:
                continue
            query = MoveLineQuery(self.env, company_ids=company_ids)
            if posted_only:
                query.where_posted_only()
            query.join_account()
            query.where_raw(SQL(
                "aml.move_id IN %s", tuple(cash_move_ids)))
            query.where_raw(SQL(
                "aml.account_id IN %s", tuple(account_ids)))
            if item in fallback_items:
                query.where_raw(SQL("aml.balance > 0"))
            self.apply_common_filters(query, options)
            query.select_account_field('account_type', alias='account_type')
            query.select(SQL("SUM(-aml.balance)"), 'cash_impact')
            query.group_by(SQL("acc.account_type"))
            by_type = {
                r['account_type']: float(r['cash_impact'] or 0.0)
                for r in query.execute()
            }
            total = self._eh_round_monetary(
                sum(by_type.values()), currency=currency,
            )
            if by_type and not self._eh_is_zero_monetary(
                    total, currency=currency):
                flows[item] = {'total': total, 'by_type': by_type}
        return flows


    INDIRECT_WORKING_CAPITAL_TYPES = (
        ('asset_receivable', _lt("Decrease (Increase) in Receivables")),
        ('liability_payable', _lt("Increase (Decrease) in Payables")),
        ('asset_current', _lt(
            "Decrease (Increase) in Other Current Assets",
        )),
        ('liability_current', _lt(
            "Increase (Decrease) in Other Current Liabilities",
        )),
    )

    @api.model
    def _get_noncash_addback_labels(self):
        return {
            'depreciation': _("Depreciation and amortisation (non-cash)"),
            'impairment': _("Impairment losses (non-cash)"),
            'provisions': _("Provisions (non-cash)"),
            'fx': _("Unrealised foreign exchange (non-cash)"),
            'fair_value': _("Fair value adjustments (non-cash)"),
        }

    def _compute_indirect_operating(
        self, company_ids, date_from, date_to, posted_only, options,
        cash_move_ids, equivalent_ids, disclosure_accounts,
        operating_disclosures, currency=None,
    ):
        currency = currency or self._eh_monetary_currency(
            options=options, company_ids=company_ids,
        )
        companies = self.env['res.company'].sudo().browse(
            [int(c) for c in company_ids])

        pl_balance = self._sum_balance_in_period(
            company_ids, self.PL_TYPES,
            date_from, date_to, posted_only, options,
        )
        net_income = -pl_balance
        tax_account_ids = set(disclosure_accounts.get('income_tax_paid', []))
        if 'eh_pnl_tax_expense_account_ids' in companies._fields:
            tax_account_ids |= set(
                companies.mapped('eh_pnl_tax_expense_account_ids').ids)
        tax_expense = self._sum_balance_on_accounts(
            company_ids, sorted(tax_account_ids),
            date_from, date_to, posted_only, options,
        )
        pbt = net_income + tax_expense

        fincost_ids = set(disclosure_accounts.get('interest_paid', []))
        if 'eh_pnl_finance_cost_account_ids' in companies._fields:
            fincost_ids |= set(
                companies.mapped('eh_pnl_finance_cost_account_ids').ids)
        adj_finance_costs = self._sum_balance_on_accounts(
            company_ids, sorted(fincost_ids),
            date_from, date_to, posted_only, options,
        )
        invinc_ids = (
            set(disclosure_accounts.get('interest_received', []))
            | set(disclosure_accounts.get('dividends_received', []))
        )
        adj_investment_income = self._sum_balance_on_accounts(
            company_ids, sorted(invinc_ids),
            date_from, date_to, posted_only, options,
        )

        addbacks = self._fetch_noncash_addbacks(
            company_ids=company_ids,
            date_from=date_from, date_to=date_to,
            posted_only=posted_only, options=options,
            cash_move_ids=cash_move_ids, equivalent_ids=equivalent_ids,
        )
        noncash_lines = []
        noncash_total = 0.0
        labels = self._get_noncash_addback_labels()
        for key in self.NONCASH_ORDER:
            amount = addbacks.get(key, 0.0)
            noncash_lines.append({
                'key': key,
                'label': labels[key],
                'amount': self._eh_round_monetary(
                    amount, currency=currency,
                ),
            })
            noncash_total += amount

        excluded_ids = sorted({
            account_id
            for ids in disclosure_accounts.values()
            for account_id in ids
        })
        wc_lines = []
        wc_total = 0.0
        for account_type, label in self.INDIRECT_WORKING_CAPITAL_TYPES:
            delta_balance = self._sum_balance_in_period(
                company_ids, (account_type,),
                date_from, date_to, posted_only, options,
                exclude_account_ids=excluded_ids,
            )
            cash_effect = -delta_balance
            wc_lines.append({
                'account_type': account_type,
                'label': str(label),
                'amount': self._eh_round_monetary(
                    cash_effect, currency=currency,
                ),
            })
            wc_total += cash_effect

        cgo = (
            pbt + adj_finance_costs + adj_investment_income
            + noncash_total + wc_total
        )
        total = cgo + sum(
            amount for _item, amount in operating_disclosures)
        return {
            'net_income': self._eh_round_monetary(
                net_income, currency=currency,
            ),
            'tax_expense': self._eh_round_monetary(
                tax_expense, currency=currency,
            ),
            'pbt': self._eh_round_monetary(pbt, currency=currency),
            'adj_finance_costs': self._eh_round_monetary(
                adj_finance_costs, currency=currency,
            ),
            'adj_investment_income': self._eh_round_monetary(
                adj_investment_income, currency=currency,
            ),
            'noncash_lines': noncash_lines,
            'wc_lines': wc_lines,
            'working_capital': self._eh_round_monetary(
                wc_total, currency=currency,
            ),
            'cgo': self._eh_round_monetary(cgo, currency=currency),
            'operating_disclosures': list(operating_disclosures),
            'total': self._eh_round_monetary(total, currency=currency),
        }

    def _fetch_noncash_addbacks(
        self, company_ids, date_from, date_to, posted_only, options,
        cash_move_ids, equivalent_ids,
    ):
        category_accounts = {
            key: tuple(self._tagged_account_ids(
                self.NONCASH_TAG_XMLIDS[key]))
            for key in self.NONCASH_ORDER
        }
        move_weights = {}
        for key in self.NONCASH_ORDER:
            account_ids = category_accounts[key]
            if key != 'depreciation' and not account_ids:
                continue
            query = MoveLineQuery(self.env, company_ids=company_ids)
            query.where_date_range(date_from=date_from, date_to=date_to)
            if posted_only:
                query.where_posted_only()
            query.join_account()
            query.where_raw(SQL(
                "acc.account_type IN %s", tuple(self.PL_TYPES)))
            if key == 'depreciation':
                if account_ids:
                    query.where_raw(SQL(
                        "(aml.account_id IN %s OR acc.account_type = %s)",
                        account_ids, 'expense_depreciation'))
                else:
                    query.where_raw(SQL(
                        "acc.account_type = %s", 'expense_depreciation'))
            else:
                query.where_raw(SQL(
                    "aml.account_id IN %s", account_ids))
            if cash_move_ids:
                query.where_raw(SQL(
                    "aml.move_id NOT IN %s", tuple(cash_move_ids)))
            self.apply_common_filters(query, options)
            query.select_field('move_id')
            query.select(SQL("SUM(ABS(aml.balance))"), 'weight')
            query.group_by('move_id')
            for row in query.execute():
                weight = float(row['weight'] or 0.0)
                if weight:
                    move_weights.setdefault(
                        row['move_id'], {})[key] = weight

        if not move_weights:
            return {}

        visible_types = (
            tuple(self.PL_TYPES) + tuple(self.WC_TYPES)
            + tuple(self.CASH_TYPES)
        )
        query = MoveLineQuery(self.env, company_ids=company_ids)
        if posted_only:
            query.where_posted_only()
        query.join_account()
        query.where_raw(SQL(
            "aml.move_id IN %s", tuple(move_weights)))
        query.where_raw(SQL(
            "acc.account_type NOT IN %s", visible_types))
        if equivalent_ids:
            query.where_raw(SQL(
                "aml.account_id NOT IN %s", tuple(equivalent_ids)))
        query.select_field('move_id')
        query.select(SQL("SUM(aml.balance)"), 'balance')
        query.group_by('move_id')
        x_by_move = {
            r['move_id']: float(r['balance'] or 0.0)
            for r in query.execute()
        }

        addbacks = {}
        for move_id, weights in move_weights.items():
            addback = -x_by_move.get(move_id, 0.0)
            if not addback:
                continue
            weight_sum = sum(weights.values())
            for key, weight in weights.items():
                addbacks[key] = (
                    addbacks.get(key, 0.0)
                    + addback * (weight / weight_sum)
                )
        return addbacks

    def _sum_balance_in_period(
        self, company_ids, account_types, date_from, date_to,
        posted_only, options, exclude_account_ids=None,
    ):
        if not account_types:
            return 0.0
        query = MoveLineQuery(self.env, company_ids=company_ids)
        query.where_date_range(date_from=date_from, date_to=date_to)
        query.where_account_types(account_types)
        if posted_only:
            query.where_posted_only()
        if exclude_account_ids:
            query.where_raw(SQL(
                "aml.account_id NOT IN %s", tuple(exclude_account_ids)))
        self.apply_common_filters(query, options)
        query.select(SQL("COALESCE(SUM(aml.balance), 0)"), 'balance')
        rows = query.execute()
        return float(rows[0].get('balance') or 0.0) if rows else 0.0

    def _sum_balance_on_accounts(
        self, company_ids, account_ids, date_from, date_to,
        posted_only, options, pl_only=True,
    ):
        if not account_ids:
            return 0.0
        query = MoveLineQuery(self.env, company_ids=company_ids)
        query.where_date_range(date_from=date_from, date_to=date_to)
        if posted_only:
            query.where_posted_only()
        query.where_raw(SQL(
            "aml.account_id IN %s", tuple(account_ids)))
        if pl_only:
            query.join_account()
            query.where_raw(SQL(
                "acc.account_type IN %s", tuple(self.PL_TYPES)))
        self.apply_common_filters(query, options)
        query.select(SQL("COALESCE(SUM(aml.balance), 0)"), 'balance')
        rows = query.execute()
        return float(rows[0].get('balance') or 0.0) if rows else 0.0

    def _render_indirect_operating_section(
        self, breakdown, section_total, show_zero, currency=None,
    ):
        currency = currency or self._eh_monetary_currency()
        section_id = 'operating'

        def _row(line_id, name, amount, kind='section_line', **meta_extra):
            meta = {'kind': kind, 'section_id': section_id}
            meta.update(meta_extra)
            return {
                'id': line_id,
                'name': name,
                'level': 1,
                'columns': [{
                    'expression_label': 'amount',
                    'value': amount,
                }],
                'unfoldable': False,
                'meta': meta,
            }

        lines = [self._section_header_line(
            _("Operating Activities (indirect method)"), section_id,
        )]
        lines.append(_row(
            'indirect-pbt', _("Profit before tax"), breakdown['pbt'],
        ))
        if show_zero or not self._eh_is_zero_monetary(
                breakdown['adj_finance_costs'], currency=currency):
            lines.append(_row(
                'indirect-adj-finance-costs',
                _("Finance costs (interest expense)"),
                breakdown['adj_finance_costs'],
            ))
        if show_zero or not self._eh_is_zero_monetary(
                breakdown['adj_investment_income'], currency=currency):
            lines.append(_row(
                'indirect-adj-investment-income',
                _("Investment income (interest and dividends)"),
                breakdown['adj_investment_income'],
            ))
        for noncash in breakdown['noncash_lines']:
            if not show_zero and self._eh_is_zero_monetary(
                    noncash['amount'], currency=currency):
                continue
            lines.append(_row(
                'indirect-noncash-%s' % noncash['key'],
                noncash['label'], noncash['amount'],
                noncash_key=noncash['key'],
            ))
        for wc in breakdown['wc_lines']:
            if not show_zero and self._eh_is_zero_monetary(
                    wc['amount'], currency=currency):
                continue
            lines.append(_row(
                'indirect-wc-%s' % wc['account_type'],
                wc['label'], wc['amount'],
                account_type=wc['account_type'],
            ))
        lines.append(_row(
            'indirect-cgo', _("Cash generated from operations"),
            breakdown['cgo'], kind='section_subtotal',
        ))
        for item, amount in breakdown['operating_disclosures']:
            line = self._disclosure_line(
                item, amount, section_id, currency=currency,
            )
            if line is not None and (
                show_zero or not self._eh_is_zero_monetary(
                    line['columns'][0]['value'], currency=currency,
                )
            ):
                lines.append(line)
        lines.append(self._section_total_line(
            _("Net cash from operating activities"),
            section_total, section_id=section_id, currency=currency,
        ))
        return lines


    def _render_noncash_register(
        self, company_ids, date_from, date_to, currency=None,
    ):
        currency = currency or self._eh_monetary_currency(
            company_ids=company_ids,
        )
        if 'eh.noncash.transaction' not in self.env:
            return [], 0.0
        records = self.env['eh.noncash.transaction'].search([
            ('company_id', 'in', [int(c) for c in company_ids]),
            ('date', '>=', self._iso_date(date_from)),
            ('date', '<=', self._iso_date(date_to)),
        ], order='date, id')
        if not records:
            return [], 0.0
        section_id = 'noncash_register'
        lines = [self._section_header_line(
            _("Non-cash investing and financing activities"), section_id,
        )]
        total = 0.0
        kind_labels = dict(
            records._fields['kind']._description_selection(self.env))
        for record in records:
            amount = self._eh_round_monetary(
                record.amount, currency=currency,
            )
            total += amount
            lines.append({
                'id': "noncash-%s" % record.id,
                'name': record.name,
                'level': 1,
                'columns': [
                    {'expression_label': 'amount', 'value': amount},
                ],
                'unfoldable': False,
                'meta': {
                    'kind': 'noncash_line',
                    'section_id': section_id,
                    'noncash_kind': record.kind,
                    'noncash_kind_label': kind_labels.get(
                        record.kind, record.kind),
                    'date': self._iso_date(record.date),
                },
            })
        total = self._eh_round_monetary(total, currency=currency)
        lines.append(self._section_total_line(
            _("Total non-cash transactions"), total,
            section_id=section_id, currency=currency,
        ))
        return lines, total
