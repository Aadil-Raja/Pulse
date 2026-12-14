from psycopg2 import Error as DatabaseError

from odoo import _, api, fields, models
from odoo.exceptions import AccessError, UserError
from odoo.tools import SQL
from odoo.tools.translate import LazyTranslate

from odoo.addons.eh_account_base.tools.sql_builder import MoveLineQuery

_lt = LazyTranslate(__name__)


_ABSOLUTE_ROW_LIMIT = 100_000


class EhGeneralLedgerHandler(models.AbstractModel):
    _name = 'eh.account.dynamic.report.handler.general_ledger'
    _inherit = 'eh.account.dynamic.report.handler'
    _description = "General Ledger report handler"

    REPORT_CODE = 'general_ledger'
    REPORT_NAME = _lt("General Ledger")

    @api.model
    def compute(self, options):
        date_from = self._extract_date(options, 'date_from')
        date_to = self._extract_date(options, 'date_to')
        company_ids = options.get('company_ids') or [self.env.company.id]
        posted_only = bool(options.get('posted_only', True))
        show_zero = bool(options.get('show_zero', False))
        currency_table = self._resolve_currency_table(options, company_ids)
        currency_meta = self._presentation_currency_meta(currency_table)
        presentation_converted = bool(
            currency_table is not None
            and not currency_table.is_monocurrency
        )
        currency = self._eh_monetary_currency(
            options=options,
            company_ids=company_ids,
            presentation_converted=presentation_converted,
        )

        lazy = bool(options.get('lazy_expand')) and not options.get(
            'eager_expand')
        if lazy:
            return self._compute_lazy(
                options, company_ids, date_from, date_to,
                posted_only, show_zero,
                currency_table=currency_table,
                presentation_converted=presentation_converted,
                currency=currency,
            )

        opening_by_account = self._fetch_opening_balances(
            company_ids=company_ids, date_from=date_from,
            posted_only=posted_only, options=options,
        )
        entries = self._fetch_line_entries(
            company_ids=company_ids,
            date_from=date_from, date_to=date_to,
            posted_only=posted_only, options=options,
        )

        company_currency_by_id = {
            company.id: company.currency_id.id
            for company in self.env['res.company'].browse(
                [int(c) for c in company_ids]
            )
        }
        currency_ids = {
            e['currency_id'] for e in entries
            if e.get('currency_id')
            and e['currency_id'] != company_currency_by_id.get(
                e.get('company_id')
            )
        }
        foreign_currencies = {
            c.id: c for c in
            self.env['res.currency'].browse(list(currency_ids))
        }

        lines = self._build_lines(
            opening_by_account, entries, show_zero, foreign_currencies,
            options=options,
            presentation_converted=presentation_converted,
            currency=currency,
        )

        return {
            'columns': self._build_columns(),
            'lines': lines,
            'totals': {},
            'generated_at': fields.Datetime.now().isoformat(),
            'meta': {
                'report_code': self.REPORT_CODE,
                'date_from': self._iso_date(date_from),
                'date_to': self._iso_date(date_to),
                'company_ids': sorted(int(c) for c in company_ids),
                'posted_only': posted_only,
                'show_zero': show_zero,
                **currency_meta,
            },
        }


    @api.model
    def _compute_lazy(
        self, options, company_ids, date_from, date_to,
        posted_only, show_zero, currency_table=None,
        presentation_converted=False, currency=None,
    ):
        opening_by_account = self._fetch_opening_balances(
            company_ids=company_ids, date_from=date_from,
            posted_only=posted_only, options=options,
        )
        period_by_account = self._fetch_period_aggregates(
            company_ids=company_ids, date_from=date_from, date_to=date_to,
            posted_only=posted_only, options=options,
            currency_table=currency_table,
            currency=currency,
        )
        currency_table = currency_table or self._resolve_currency_table(
            options, company_ids)
        currency_meta = self._presentation_currency_meta(currency_table)
        if currency is None:
            presentation_converted = bool(
                currency_table is not None
                and not currency_table.is_monocurrency
            )
            currency = self._eh_monetary_currency(
                options=options,
                company_ids=company_ids,
                presentation_converted=presentation_converted,
            )

        account_ids = set(opening_by_account) | set(period_by_account)
        account_meta = {}
        if account_ids:
            for acc in self.env['account.account'].browse(
                    sorted(account_ids)).sorted(
                        key=lambda account: account.code or ''):
                account_meta[acc.id] = {
                    'code': acc.code or '', 'name': acc.name or '',
                }

        ordered_account_ids = sorted(
            account_ids, key=lambda i: account_meta.get(i, {}).get('code', ''))

        lines = []
        for account_id in ordered_account_ids:
            opening = self._eh_round_monetary(
                opening_by_account.get(account_id, 0.0), currency=currency)
            agg = period_by_account.get(account_id)
            period_debit = self._eh_round_monetary(
                agg['debit'], currency=currency) if agg else 0.0
            period_credit = self._eh_round_monetary(
                agg['credit'], currency=currency) if agg else 0.0
            has_activity = bool(agg and agg['count'])
            if (
                not show_zero
                and self._eh_is_zero_monetary(opening, currency=currency)
                and not has_activity
            ):
                continue
            closing = self._eh_round_monetary(
                opening + period_debit - period_credit,
                currency=currency,
            )
            meta = account_meta.get(
                account_id, {'code': '', 'name': ''})

            header = self._account_header_line(account_id, meta)
            self._eh_apply_leaf_lazy_flags(header, options)
            lines.append(header)
            lines.append(self._opening_line(account_id, opening))
            lines.append(
                self._account_total_line(account_id, meta, closing))
        return {
            'columns': self._build_columns(),
            'lines': lines,
            'totals': {},
            'generated_at': fields.Datetime.now().isoformat(),
            'meta': {
                'report_code': self.REPORT_CODE,
                'date_from': self._iso_date(date_from),
                'date_to': self._iso_date(date_to),
                'company_ids': sorted(int(c) for c in company_ids),
                'posted_only': posted_only,
                'show_zero': show_zero,
                'lazy': True,
                **currency_meta,
            },
        }

    @api.model
    def _fetch_period_aggregates(
        self, company_ids, date_from, date_to, posted_only, options,
        currency_table=None, currency=None,
    ):
        query = self._base_query(
            company_ids=company_ids, date_from=date_from, date_to=date_to,
            posted_only=posted_only, options=options,
            currency_table=currency_table,
        )
        if currency is None:
            currency = self._eh_monetary_currency(
                options=options,
                company_ids=company_ids,
                presentation_converted=query._has_currency_conversion(),
            )
        query.select_field('account_id')
        query.select(
            SQL(
                "SUM(%s)",
                self._eh_line_rounded_sql(query._debit_expr(), currency),
            ),
            'period_debit',
        )
        query.select(
            SQL(
                "SUM(%s)",
                self._eh_line_rounded_sql(query._credit_expr(), currency),
            ),
            'period_credit',
        )
        query.select(SQL("COUNT(aml.id)"), 'row_count')
        query.group_by(SQL("aml.account_id"))
        rows = query.execute()
        return {
            r['account_id']: {
                'debit': float(r['period_debit'] or 0.0),
                'credit': float(r['period_credit'] or 0.0),
                'count': int(r['row_count'] or 0),
            }
            for r in rows
        }

    @api.model
    def _eh_line_rounded_sql(self, expression, currency):
        rounding = float(currency.rounding or 0.01)
        return SQL(
            "ROUND((%s)::numeric / (%s)::numeric) * (%s)::numeric",
            expression,
            rounding,
            rounding,
        )

    @api.model
    def expand_account_line(self, options, line_id, offset=0, limit=None):
        try:
            offset = max(0, int(offset or 0))
        except (TypeError, ValueError, OverflowError):
            offset = 0
        empty = {
            'child_lines': [], 'has_more': False,
            'next_offset': offset, 'total_count': 0,
        }
        account_id = self._expand_account_id_from_line_id(line_id)
        if account_id is None:
            return empty
        try:
            date_from = self._extract_date(options, 'date_from')
            date_to = self._extract_date(options, 'date_to')
        except UserError:
            return empty

        company_ids = options.get('company_ids') or [self.env.company.id]
        posted_only = bool(options.get('posted_only', True))
        currency_table = self._resolve_currency_table(options, company_ids)
        presentation_converted = bool(
            currency_table is not None
            and not currency_table.is_monocurrency
        )
        currency = self._eh_monetary_currency(
            options=options,
            company_ids=company_ids,
            presentation_converted=presentation_converted,
        )

        if limit is None:
            limit = self._resolve_expand_page_size(options)
        try:
            limit = int(limit)
        except (TypeError, ValueError, OverflowError):
            limit = self._resolve_expand_page_size(options)
        if limit <= 0:
            limit = self._resolve_expand_page_size(options)
        limit = min(limit, self._MAX_EXPAND_PAGE_SIZE)

        opening_by_account = self._fetch_opening_balances(
            company_ids=company_ids, date_from=date_from,
            posted_only=posted_only, options=options,
        )
        opening = self._eh_round_monetary(
            opening_by_account.get(account_id, 0.0), currency=currency)

        prefix = self._expand_prefix_balance(
            options, account_id, date_from, date_to,
            posted_only, company_ids, offset,
            currency=currency,
            currency_table=currency_table,
        )
        running = self._eh_round_monetary(
            opening + prefix, currency=currency)

        count_query = self._expand_build_page_query(
            options, account_id, date_from, date_to,
            currency_table=currency_table,
        )
        count_query.select_count(alias='row_count')
        count_rows = count_query.execute()
        total_count = int(count_rows[0]['row_count']) if count_rows else 0

        page_query = self._expand_build_page_query(
            options, account_id, date_from, date_to,
            currency_table=currency_table,
        )
        self._expand_select_columns(page_query)
        page_query.select_field('company_id')
        page_query.order_by('date', 'ASC')
        page_query.order_by('id', 'ASC')
        page_query.offset(offset)
        page_query.limit(limit + 1)
        rows = page_query.execute()

        has_more = len(rows) > limit
        if has_more:
            rows = rows[:limit]

        company_currency_by_id = {
            company.id: company.currency_id.id
            for company in self.env['res.company'].browse(
                [int(c) for c in company_ids]
            )
        }
        currency_ids = {
            r['currency_id'] for r in rows
            if r.get('currency_id')
            and r['currency_id'] != company_currency_by_id.get(
                r.get('company_id')
            )
        }
        foreign_currencies = {
            c.id: c for c in
            self.env['res.currency'].browse(list(currency_ids))
        }

        child_lines = []
        for entry in rows:
            debit = self._eh_round_monetary(
                float(entry.get('debit') or 0.0), currency=currency)
            credit = self._eh_round_monetary(
                float(entry.get('credit') or 0.0), currency=currency)
            running = self._eh_round_monetary(
                running + debit - credit, currency=currency)
            child_lines.append(
                self._entry_line(
                    entry, debit, credit, running, foreign_currencies))

        return {
            'child_lines': child_lines,
            'has_more': has_more,
            'next_offset': offset + len(rows),
            'total_count': total_count,
            'presentation_currency_converted': presentation_converted,
        }

    @api.model
    def _expand_prefix_balance(
        self, options, account_id, date_from, date_to,
        posted_only, company_ids, offset, currency=None,
        currency_table=None,
    ):
        if not offset:
            return 0.0
        try:
            with self.env.cr.savepoint():
                currency = currency or self._eh_monetary_currency(
                    options=options,
                    company_ids=company_ids,
                    presentation_converted=bool(
                        options.get('presentation_currency_id')),
                )
                prefix_query = self._expand_build_page_query(
                    options, account_id, date_from, date_to,
                    currency_table=currency_table,
                )
                prefix_query.select(
                    self._eh_line_rounded_sql(
                        prefix_query._debit_expr(), currency,
                    ),
                    'debit',
                )
                prefix_query.select(
                    self._eh_line_rounded_sql(
                        prefix_query._credit_expr(), currency,
                    ),
                    'credit',
                )
                prefix_query.order_by('date', 'ASC')
                prefix_query.order_by('id', 'ASC')
                prefix_query.limit(offset)
                sql = SQL(
                    "SELECT COALESCE(SUM(prefix.debit - prefix.credit), 0) "
                    "FROM (%s) prefix",
                    prefix_query.build(),
                )
                self.env.flush_all()
                self.env.cr.execute(sql)
                row = self.env.cr.fetchone()
                return self._eh_round_monetary(
                    float(row[0] or 0.0) if row else 0.0,
                    currency=currency,
                )
        except DatabaseError as exc:
            raise UserError(_(
                "General Ledger running balance could not be calculated. "
                "No partial page was returned; reload the report and try "
                "again."
            )) from exc

    @api.model
    def get_drilldown_action(self, options, line_id):
        if line_id and line_id.startswith('aml-'):
            try:
                aml_id = int(line_id.split('-', 1)[1])
            except ValueError:
                return None
            aml = self.env['account.move.line'].browse(aml_id).exists()
            if not aml:
                return None
            return {
                'type': 'ir.actions.act_window',
                'name': _("Journal Entry"),
                'res_model': 'account.move',
                'res_id': aml.move_id.id,
                'view_mode': 'form',
                'views': [(False, 'form')],
            }
        return super().get_drilldown_action(options, line_id)


    def _build_columns(self):
        return [
            {'expression_label': 'description', 'name': _("Description"),
             'figure_type': 'string'},
            {'expression_label': 'date', 'name': _("Date"),
             'figure_type': 'string'},
            {'expression_label': 'journal', 'name': _("Journal"),
             'figure_type': 'string'},
            {'expression_label': 'move', 'name': _("Move"),
             'figure_type': 'string'},
            {'expression_label': 'partner', 'name': _("Partner"),
             'figure_type': 'string'},
            {'expression_label': 'label', 'name': _("Label"),
             'figure_type': 'string'},
            {'expression_label': 'debit', 'name': _("Debit"),
             'figure_type': 'monetary'},
            {'expression_label': 'credit', 'name': _("Credit"),
             'figure_type': 'monetary'},
            {'expression_label': 'balance', 'name': _("Balance"),
             'figure_type': 'monetary'},
            {'expression_label': 'foreign', 'name': _("Amount in Currency"),
             'figure_type': 'string'},
        ]

    def _fetch_opening_balances(
        self, company_ids, date_from, posted_only, options,
    ):
        currency_table = self._resolve_currency_table(options, company_ids)

        fy_starts = self._fiscalyear_starts(company_ids, date_from)
        fy_case = self._fiscalyear_start_case(fy_starts, date_from)
        unaffected_by_company = self._unaffected_account_ids(company_ids)

        if set(int(c) for c in company_ids) - set(unaffected_by_company):
            return self._fetch_opening_balances_legacy(
                company_ids, date_from, posted_only, options, currency_table,
            )

        pl_predicate = SQL(
            "(acc.account_type LIKE %s OR acc.account_type LIKE %s)",
            'income%', 'expense%',
        )

        try:
            with self.env.cr.savepoint():
                return self._fetch_opening_balances_fy_aware(
                    company_ids, date_from, posted_only, options,
                    currency_table, fy_case, pl_predicate,
                    unaffected_by_company,
                )
        except DatabaseError:
            return self._fetch_opening_balances_legacy(
                company_ids, date_from, posted_only, options, currency_table,
            )

    def _fetch_opening_balances_fy_aware(
        self, company_ids, date_from, posted_only, options,
        currency_table, fy_case, pl_predicate, unaffected_by_company,
    ):
        balance = currency_table is not None and not currency_table.is_monocurrency
        bal_sql = (
            SQL("(aml.balance) * %s", currency_table.rate_expr())
            if balance else SQL("aml.balance")
        )

        query = MoveLineQuery(
            self.env, company_ids=company_ids, currency_table=currency_table)
        query.where_raw(SQL("aml.date < %s", date_from))
        if posted_only:
            query.where_posted_only()
        self.apply_common_filters(query, options)
        query.join_account()

        query.select_field('company_id')
        query.select_field('account_id')
        query.select(
            SQL(
                "SUM(CASE WHEN %s THEN "
                "(CASE WHEN aml.date >= (%s) THEN (%s) ELSE 0 END) "
                "ELSE (%s) END)",
                pl_predicate, fy_case, bal_sql, bal_sql,
            ),
            'account_opening',
        )
        query.select(
            SQL(
                "SUM(CASE WHEN %s AND aml.date < (%s) THEN (%s) ELSE 0 END)",
                pl_predicate, fy_case, bal_sql,
            ),
            'prior_pl',
        )
        query.group_by(SQL("aml.company_id"))
        query.group_by(SQL("aml.account_id"))

        rows = query.execute()

        openings = {}
        unaffected_roll = {}
        account_scope_filtered = bool(
            options.get('account_ids') or options.get('account_type_ids')
        )
        visible_account_ids = {
            int(account_id) for account_id in options.get('account_ids') or ()
        }
        visible_account_types = set(
            options.get('account_type_ids') or ()
        )
        visible_unaffected_by_company = {
            company_id: unaffected_id
            for company_id, unaffected_id in unaffected_by_company.items()
            if (not visible_account_ids
                or unaffected_id in visible_account_ids)
            and (not visible_account_types
                 or 'equity_unaffected' in visible_account_types)
        }
        for r in rows:
            account_id = r['account_id']
            company_id = r['company_id']
            account_opening = float(r['account_opening'] or 0.0)
            if account_opening:
                openings[account_id] = (
                    openings.get(account_id, 0.0) + account_opening)
            if not account_scope_filtered:
                prior = float(r['prior_pl'] or 0.0)
                if prior:
                    unaffected_roll[company_id] = (
                        unaffected_roll.get(company_id, 0.0) + prior)

        if account_scope_filtered:
            unaffected_roll = {}
            if visible_unaffected_by_company:
                source_options = dict(options)
                source_options.pop('account_ids', None)
                source_options.pop('account_type_ids', None)
                unaffected_roll = self._fetch_prior_pl_roll(
                    company_ids, date_from, posted_only, source_options,
                    currency_table, fy_case, pl_predicate, bal_sql,
                )

        for company_id, amount in unaffected_roll.items():
            if not amount:
                continue
            unaffected_id = visible_unaffected_by_company.get(company_id)
            if not unaffected_id:
                continue
            openings[unaffected_id] = openings.get(unaffected_id, 0.0) + amount

        return {k: v for k, v in openings.items()}

    def _fetch_prior_pl_roll(
        self, company_ids, date_from, posted_only, options,
        currency_table, fy_case, pl_predicate, bal_sql,
    ):
        query = MoveLineQuery(
            self.env, company_ids=company_ids, currency_table=currency_table,
        )
        query.where_raw(SQL("aml.date < %s", date_from))
        if posted_only:
            query.where_posted_only()
        self.apply_common_filters(query, options)
        query.join_account()
        query.select_field('company_id')
        query.select(
            SQL(
                "SUM(CASE WHEN %s AND aml.date < (%s) THEN (%s) ELSE 0 END)",
                pl_predicate, fy_case, bal_sql,
            ),
            'prior_pl',
        )
        query.group_by(SQL("aml.company_id"))
        return {
            row['company_id']: float(row['prior_pl'] or 0.0)
            for row in query.execute()
            if row['prior_pl']
        }

    def _fetch_opening_balances_legacy(
        self, company_ids, date_from, posted_only, options,
        currency_table=None,
    ):
        query = MoveLineQuery(
            self.env, company_ids=company_ids, currency_table=currency_table)
        query.where_raw(SQL("aml.date < %s", date_from))
        if posted_only:
            query.where_posted_only()
        self.apply_common_filters(query, options)

        query.select_field('account_id')
        query.select_balance_sum_converted('opening_balance')
        query.group_by(SQL("aml.account_id"))

        rows = query.execute()
        return {
            r['account_id']: float(r['opening_balance'] or 0.0)
            for r in rows
        }

    def _unaffected_account_ids(self, company_ids):
        result = {}
        companies = self.env['res.company'].browse([
            int(c) for c in (company_ids or [])
        ]).exists()
        Account = self.env['account.account']
        for company in companies:
            try:
                scoped = Account.with_company(company)
                domain = [('account_type', '=', 'equity_unaffected')]
                domain_builder = getattr(scoped, '_check_company_domain', None)
                if domain_builder:
                    domain.extend(domain_builder(company))
                elif 'company_id' in scoped._fields:
                    domain.append(('company_id', '=', company.id))
                with self.env.cr.savepoint():
                    account = scoped.search(domain, limit=1)
                if account:
                    result[company.id] = account.id
            except AccessError:
                continue
        return result

    def _fetch_line_entries(
        self, company_ids, date_from, date_to, posted_only, options,
    ):
        row_limit = self._resolve_row_limit(options)
        count_query = self._base_query(
            company_ids=company_ids, date_from=date_from, date_to=date_to,
            posted_only=posted_only, options=options,
        )
        count_query.select(SQL("COUNT(aml.id)"), 'row_count')
        count_rows = count_query.execute()
        total_rows = int(count_rows[0]['row_count']) if count_rows else 0
        if total_rows > row_limit:
            raise UserError(_(
                "General Ledger would return %(total)s journal items, "
                "exceeding the cap of %(limit)s. Narrow the date range "
                "or add account / partner filters, or pass options."
                "row_limit up to %(ceiling)s for an explicit higher cap.",
                total=total_rows,
                limit=row_limit,
                ceiling=_ABSOLUTE_ROW_LIMIT,
            ))

        query = self._base_query(
            company_ids=company_ids, date_from=date_from, date_to=date_to,
            posted_only=posted_only, options=options,
        )
        query.select_field('id', alias='aml_id')
        query.select_field('account_id')
        query.select_field('partner_id')
        query.select_field('date')
        query.select_debit_converted()
        query.select_credit_converted()
        query.select_balance_converted()
        query.select_field('amount_currency')
        query.select_field('currency_id')
        query.select_field('company_id')
        query.select_field('name', alias='line_label')
        query.select_field('ref')
        query.select_account_field('code', alias='account_code')
        query.select_account_field('name', alias='account_name')
        query.join_journal()
        query.select(SQL("aj.code"), 'journal_code')
        query.join_partner()
        query.select(SQL("p.name"), 'partner_name')
        query.select(SQL("am.name"), 'move_name')

        query.order_by_account_field('code', 'ASC')
        query.order_by('date', 'ASC')
        query.order_by('id', 'ASC')
        query.limit(row_limit)

        return query.execute()

    def _base_query(
        self, company_ids, date_from, date_to, posted_only, options,
        currency_table=None,
    ):
        currency_table = currency_table or self._resolve_currency_table(
            options, company_ids,
        )
        query = MoveLineQuery(
            self.env, company_ids=company_ids,
            currency_table=currency_table,
        )
        query.where_date_range(date_from=date_from, date_to=date_to)
        if posted_only:
            query.where_posted_only()
        self.apply_common_filters(query, options)
        return query

    @api.model
    def _resolve_row_limit(self, options):
        soft_cap = self.env.company.eh_gl_row_limit or 10000
        requested = options.get('row_limit')
        if requested is None:
            if options.get('eager_expand'):
                return _ABSOLUTE_ROW_LIMIT
            return soft_cap
        try:
            requested = int(requested)
        except (TypeError, ValueError):
            return soft_cap
        if requested <= 0:
            return soft_cap
        return min(requested, _ABSOLUTE_ROW_LIMIT)

    def _build_lines(
        self, opening_by_account, entries, show_zero,
        foreign_currencies=None, options=None,
        presentation_converted=False, currency=None,
    ):
        currency = currency or self._eh_monetary_currency(
            options=options,
            company_ids=(options or {}).get('company_ids'),
            presentation_converted=presentation_converted,
        )
        entries_by_account = {}
        account_meta = {}
        for entry in entries:
            entries_by_account.setdefault(entry['account_id'], []).append(entry)
            account_meta.setdefault(entry['account_id'], {
                'code': entry['account_code'],
                'name': entry['account_name'],
            })

        accounts_with_opening_only = (
            set(opening_by_account.keys()) - set(entries_by_account.keys())
        )
        if accounts_with_opening_only:
            for acc in self.env['account.account'].browse(
                list(accounts_with_opening_only),
            ).sorted(key=lambda account: account.code or ''):
                account_meta[acc.id] = {
                    'code': acc.code or '',
                    'name': acc.name or '',
                }

        ordered_account_ids = list(entries_by_account.keys())
        ordered_account_ids += sorted(
            accounts_with_opening_only,
            key=lambda i: account_meta[i]['code'],
        )

        lines = []
        for account_id in ordered_account_ids:
            opening = self._eh_round_monetary(
                opening_by_account.get(account_id, 0.0), currency=currency)
            account_entries = entries_by_account.get(account_id, [])
            meta = account_meta[account_id]

            if (
                not show_zero
                and self._eh_is_zero_monetary(opening, currency=currency)
                and not account_entries
            ):
                continue

            lines.append(self._account_header_line(account_id, meta))
            lines.append(self._opening_line(account_id, opening))

            running = opening
            for entry in account_entries:
                debit = self._eh_round_monetary(
                    float(entry.get('debit') or 0.0), currency=currency)
                credit = self._eh_round_monetary(
                    float(entry.get('credit') or 0.0), currency=currency)
                running = self._eh_round_monetary(
                    running + debit - credit, currency=currency)
                lines.append(self._entry_line(
                    entry, debit, credit, running,
                    foreign_currencies or {},
                ))

            lines.append(self._account_total_line(account_id, meta, running))
        return lines

    def _account_header_line(self, account_id, meta):
        return {
            'id': "account-%s" % account_id,
            'name': "%s %s" % (meta['code'], meta['name']),
            'level': 0,
            'columns': [
                {'expression_label': 'date', 'value': ''},
                {'expression_label': 'journal', 'value': ''},
                {'expression_label': 'move', 'value': ''},
                {'expression_label': 'partner', 'value': ''},
                {'expression_label': 'label', 'value': ''},
                {'expression_label': 'debit', 'value': ''},
                {'expression_label': 'credit', 'value': ''},
                {'expression_label': 'balance', 'value': ''},
                {'expression_label': 'foreign', 'value': ''},
            ],
            'unfoldable': False,
            'meta': {
                'kind': 'account_header',
                'account_id': account_id,
                'account_code': meta['code'],
            },
        }

    def _opening_line(self, account_id, opening):
        return {
            'id': "account-%s-opening" % account_id,
            'name': _("Initial Balance"),
            'level': 1,
            'columns': [
                {'expression_label': 'date', 'value': ''},
                {'expression_label': 'journal', 'value': ''},
                {'expression_label': 'move', 'value': ''},
                {'expression_label': 'partner', 'value': ''},
                {'expression_label': 'label', 'value': ''},
                {'expression_label': 'debit', 'value': ''},
                {'expression_label': 'credit', 'value': ''},
                {'expression_label': 'balance', 'value': opening},
                {'expression_label': 'foreign', 'value': ''},
            ],
            'unfoldable': False,
            'meta': {'kind': 'opening_balance', 'account_id': account_id},
        }

    def _entry_line(self, entry, debit, credit, running_balance,
                    foreign_currencies=None):
        foreign_currencies = foreign_currencies or {}
        foreign = ''
        cur_id = entry.get('currency_id')
        amount_currency = entry.get('amount_currency')
        if cur_id and cur_id in foreign_currencies and amount_currency:
            foreign_currency = foreign_currencies[cur_id]
            rounded = self._eh_round_monetary(
                float(amount_currency), currency=foreign_currency)
            foreign = "%.*f %s" % (
                foreign_currency.decimal_places,
                rounded,
                foreign_currency.name,
            )
        return {
            'id': "aml-%s" % entry['aml_id'],
            'name': entry.get('ref') or entry.get('line_label') or '',
            'level': 1,
            'columns': [
                {'expression_label': 'date',
                 'value': self._iso_date(entry['date']) if entry.get('date') else None},
                {'expression_label': 'journal',
                 'value': entry.get('journal_code') or ''},
                {'expression_label': 'move',
                 'value': entry.get('move_name') or ''},
                {'expression_label': 'partner',
                 'value': entry.get('partner_name') or ''},
                {'expression_label': 'label',
                 'value': entry.get('line_label') or ''},
                {'expression_label': 'debit', 'value': debit},
                {'expression_label': 'credit', 'value': credit},
                {'expression_label': 'balance', 'value': running_balance},
                {'expression_label': 'foreign', 'value': foreign},
            ],
            'unfoldable': False,
            'meta': {
                'kind': 'aml',
                'aml_id': entry['aml_id'],
                'account_id': entry['account_id'],
            },
        }

    def _account_total_line(self, account_id, meta, closing):
        return {
            'id': "account-%s-total" % account_id,
            'name': _("Total %(code)s %(name)s") % {
                'code': meta['code'], 'name': meta['name'],
            },
            'level': 0,
            'columns': [
                {'expression_label': 'date', 'value': ''},
                {'expression_label': 'journal', 'value': ''},
                {'expression_label': 'move', 'value': ''},
                {'expression_label': 'partner', 'value': ''},
                {'expression_label': 'label', 'value': ''},
                {'expression_label': 'debit', 'value': ''},
                {'expression_label': 'credit', 'value': ''},
                {'expression_label': 'balance', 'value': closing},
                {'expression_label': 'foreign', 'value': ''},
            ],
            'unfoldable': False,
            'meta': {'kind': 'account_total', 'account_id': account_id},
        }
