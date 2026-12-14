from odoo import _, api, fields, models
from odoo.exceptions import UserError
from odoo.tools import SQL
from odoo.tools.translate import LazyTranslate

from odoo.addons.eh_account_base.tools.sql_builder import MoveLineQuery

_lt = LazyTranslate(__name__)


class EhBankReconciliationHandler(models.AbstractModel):
    _name = 'eh.account.dynamic.report.handler.bank_reconciliation'
    _inherit = 'eh.account.dynamic.report.handler'
    _description = "Bank Reconciliation proof report handler"

    REPORT_CODE = 'bank_reconciliation'
    REPORT_NAME = _lt("Bank Reconciliation")

    _UNSUPPORTED_OPTION_KEYS = frozenset({
        'partner_ids',
        'account_ids',
        'account_type_ids',
        'analytic_account_ids',
        'analytic_plan_ids',
        'presentation_currency_id',
        'show_zero',
    })

    @api.model
    def compute(self, options):
        options = dict(options or {})
        for key in self._UNSUPPORTED_OPTION_KEYS:
            options.pop(key, None)
        date_to = self._extract_date(options, 'date_to')
        company_ids = options.get('company_ids') or [self.env.company.id]
        posted_only = bool(options.get('posted_only', True))
        journals = self._resolve_bank_journals(options, company_ids)
        currency = self._resolve_proof_currency(
            journals, options=options, company_ids=company_ids,
        )

        meta = {
            'report_code': self.REPORT_CODE,
            'date_to': self._iso_date(date_to),
            'company_ids': sorted(int(c) for c in company_ids),
            'posted_only': posted_only,
            'unsupported_option_keys': sorted(
                self._UNSUPPORTED_OPTION_KEYS),
            'proof_currency_id': currency.id,
        }

        lines = []
        grand_book = 0.0
        grand_adjusted_book = 0.0
        grand_diff = 0.0
        for journal in journals:
            (
                section_lines,
                book_balance,
                adjusted_book,
                difference,
            ) = self._build_journal_proof(
                journal, date_to=date_to,
                company_ids=company_ids, posted_only=posted_only,
                options=options, currency=currency,
            )
            lines.extend(section_lines)
            grand_book += book_balance
            grand_adjusted_book += adjusted_book
            grand_diff += difference

        if not journals:
            meta['note'] = _(
                "No bank or cash journals are in scope for this company.")

        return {
            'columns': self._build_columns(),
            'lines': lines,
            'totals': {
                'amount': self._eh_round_monetary(
                    grand_adjusted_book, currency=currency),
                'book_balance': self._eh_round_monetary(
                    grand_book, currency=currency),
                'adjusted_book_balance': self._eh_round_monetary(
                    grand_adjusted_book, currency=currency),
                'difference': self._eh_round_monetary(
                    grand_diff, currency=currency),
            },
            'generated_at': fields.Datetime.now().isoformat(),
            'meta': meta,
            'currency': self._currency_payload(currency),
        }


    @api.model
    def _build_columns(self):
        return [
            {'expression_label': 'label', 'name': _("Description"),
             'figure_type': 'string'},
            {'expression_label': 'amount', 'name': _("Amount"),
             'figure_type': 'monetary'},
        ]


    @api.model
    def _resolve_bank_journals(self, options, company_ids):
        Journal = self.env['account.journal'].sudo()
        domain = [
            ('company_id', 'in', list(company_ids)),
            ('type', 'in', ('bank', 'cash')),
        ]
        journal_ids = options.get('journal_ids')
        if journal_ids:
            domain.append(('id', 'in', list(journal_ids)))
        return Journal.search(domain, order='id')

    @api.model
    def _resolve_proof_currency(self, journals, options, company_ids):
        currencies = {
            (journal.currency_id or journal.company_id.currency_id).id
            for journal in journals
        }
        if len(currencies) > 1:
            raise UserError(_(
                "Bank reconciliation journals use different currencies. "
                "Select journals with one shared currency and rerun the proof."
            ))
        if currencies:
            return self.env['res.currency'].browse(next(iter(currencies)))
        return self._eh_monetary_currency(
            options=options, company_ids=company_ids,
        )

    @staticmethod
    def _currency_payload(currency):
        return {
            'id': currency.id,
            'name': currency.name,
            'symbol': currency.symbol,
            'position': currency.position,
            'decimal_places': currency.decimal_places,
            'multi_currency': False,
        }


    @api.model
    def _build_journal_proof(
        self, journal, date_to, company_ids, posted_only, options,
        currency=None,
    ):
        currency = currency or (
            journal.currency_id or journal.company_id.currency_id)
        section_id = "journal-%s" % journal.id
        lines = [{
            'id': "%s-header" % section_id,
            'name': _("%(journal)s (%(code)s)",
                      journal=journal.name, code=journal.code or ''),
            'level': 0,
            'columns': [{'expression_label': 'amount', 'value': ''}],
            'unfoldable': False,
            'meta': {'kind': 'section_header', 'section_id': section_id,
                     'journal_id': journal.id},
        }]

        last_stmt_balance = self._last_statement_balance(
            journal, date_to, currency=currency)
        lines.append(self._proof_line(
            "%s-last-stmt" % section_id,
            _("Last statement balance"), last_stmt_balance,
            kind='statement_balance', currency=currency))

        receipt_lines, receipts_total = self._outstanding_section(
            journal, date_to, section_id, inbound=True,
            label=_("Outstanding receipts"), company_ids=company_ids,
            posted_only=posted_only, currency=currency)
        lines.extend(receipt_lines)

        payment_lines, payments_total = self._outstanding_section(
            journal, date_to, section_id, inbound=False,
            label=_("Outstanding payments"), company_ids=company_ids,
            posted_only=posted_only, currency=currency)
        lines.extend(payment_lines)

        adjusted_bank = self._eh_round_monetary(
            last_stmt_balance + receipts_total - payments_total,
            currency=currency,
        )
        lines.append(self._proof_line(
            "%s-adjusted" % section_id,
            _("Adjusted bank balance"), adjusted_bank, kind='subtotal',
            currency=currency))

        book_balance = self._book_balance(
            journal, date_to, company_ids, posted_only, options,
            currency=currency)
        lines.append(self._proof_line(
            "%s-book" % section_id,
            _("Book balance per GL"), book_balance, kind='cash_balance',
            currency=currency))

        adjusted_book = self._eh_round_monetary(
            book_balance + receipts_total - payments_total,
            currency=currency,
        )
        lines.append(self._proof_line(
            "%s-adjusted-book" % section_id,
            _("Adjusted book cash"), adjusted_book, kind='subtotal',
            currency=currency))

        difference = self._eh_round_monetary(
            adjusted_book - adjusted_bank, currency=currency)
        lines.append(self._proof_line(
            "%s-difference" % section_id,
            _("Unexplained difference"), difference, kind='balance_check',
            currency=currency))

        return lines, book_balance, adjusted_book, difference


    @api.model
    def _last_statement_balance(self, journal, date_to, currency=None):
        Statement = self.env['account.bank.statement'].sudo()
        candidates = Statement.search(
            [('journal_id', '=', journal.id)],
            order='id desc')
        statement = self._pick_latest_statement(candidates, date_to)
        if not statement:
            return 0.0
        in_window = statement.line_ids.filtered(
            lambda l: l.date and l.date <= date_to)
        total = sum(in_window.mapped('amount'))
        currency = currency or (
            journal.currency_id or journal.company_id.currency_id)
        return self._eh_round_monetary(
            float(statement.balance_start or 0.0) + float(total or 0.0),
            currency=currency,
        )

    @staticmethod
    def _statement_effective_date(statement):
        if statement.date:
            return statement.date
        line_dates = [l.date for l in statement.line_ids if l.date]
        return max(line_dates) if line_dates else None

    @api.model
    def _pick_latest_statement(self, candidates, date_to):
        best = None
        best_key = None
        for stmt in candidates:
            eff = self._statement_effective_date(stmt)
            if eff is not None and eff > date_to:
                continue
            key = (1, eff, stmt.id) if eff is not None else (0, None, stmt.id)
            if best is None:
                best, best_key = stmt, key
                continue
            if self._key_gt(key, best_key):
                best, best_key = stmt, key
        return best

    @staticmethod
    def _key_gt(a, b):
        if a[0] != b[0]:
            return a[0] > b[0]
        if a[0] == 1:
            if a[1] != b[1]:
                return a[1] > b[1]
            return a[2] > b[2]
        return a[2] > b[2]


    @api.model
    def _outstanding_accounts(self, journal, inbound):
        if inbound:
            accounts = (
                journal._get_journal_inbound_outstanding_payment_accounts())
        else:
            accounts = (
                journal._get_journal_outbound_outstanding_payment_accounts())
        return accounts.ids if accounts else []

    @staticmethod
    def _historical_residual_sql(date_to):
        return SQL("""(
            aml.amount_currency
            - COALESCE((
                SELECT SUM(apr.debit_amount_currency)
                  FROM account_partial_reconcile apr
                 WHERE apr.debit_move_id = aml.id
                   AND apr.max_date <= %s
            ), 0)
            + COALESCE((
                SELECT SUM(apr.credit_amount_currency)
                  FROM account_partial_reconcile apr
                 WHERE apr.credit_move_id = aml.id
                   AND apr.max_date <= %s
            ), 0)
        )""", date_to, date_to)

    @api.model
    def _outstanding_section(
        self, journal, date_to, parent_section_id, inbound, label,
        company_ids, posted_only, currency=None,
    ):
        sub_id = "%s-%s" % (
            parent_section_id, 'receipts' if inbound else 'payments')
        account_ids = self._outstanding_accounts(journal, inbound)
        header = {
            'id': "%s-header" % sub_id,
            'name': label,
            'level': 1,
            'columns': [{'expression_label': 'amount', 'value': ''}],
            'unfoldable': True,
            'unfolded': True,
            'meta': {'kind': 'section_line', 'section_id': sub_id},
        }
        if not account_ids:
            header['columns'] = [{'expression_label': 'amount', 'value': 0.0}]
            return [header], 0.0

        historical_residual = self._historical_residual_sql(date_to)
        query = MoveLineQuery(self.env, company_ids=company_ids)
        query.where_accounts(account_ids)
        query.where_journals([journal.id])
        query.where_date_range(date_to=date_to)
        if posted_only:
            query.where_posted_only()
        query.where_raw(SQL(
            "%s > 0" if inbound else "%s < 0",
            historical_residual,
        ))
        query.select_field('id', alias='aml_id')
        query.select_field('date')
        query.select_field('currency_id')
        query.select_field('name', alias='line_label')
        query.select(SQL("am.name"), 'move_name')
        query.select(historical_residual, 'historical_residual')
        query.order_by('date', 'ASC')
        query.order_by('id', 'ASC')
        move_lines = query.execute()

        lines = [header]
        total = 0.0
        currency = currency or (
            journal.currency_id or journal.company_id.currency_id)
        for ml in move_lines:
            if ml.get('currency_id') != currency.id:
                raise UserError(_(
                    "Outstanding item %(line)s is in a different currency "
                    "from bank journal %(journal)s. Correct the journal item "
                    "before rerunning the reconciliation proof.",
                    line=ml.get('move_name') or ml.get('aml_id'),
                    journal=journal.display_name,
                ))
            residual = float(ml.get('historical_residual') or 0.0)
            if self._eh_is_zero_monetary(residual, currency=currency):
                continue
            amount = self._eh_round_monetary(
                abs(residual), currency=currency)
            total += amount
            lines.append({
                'id': "outstanding-%s" % ml['aml_id'],
                'name': self._outstanding_line_label(ml),
                'level': 2,
                'parent_id': "%s-header" % sub_id,
                'columns': [{'expression_label': 'amount', 'value': amount}],
                'unfoldable': False,
                'meta': {
                    'kind': 'outstanding_item',
                    'move_line_id': ml['aml_id'],
                    'date': (
                        self._iso_date(ml.get('date'))
                        if ml.get('date') else ''
                    ),
                },
            })
        total = self._eh_round_monetary(total, currency=currency)
        header['columns'] = [{'expression_label': 'amount', 'value': total}]
        return lines, total

    @staticmethod
    def _outstanding_line_label(ml):
        bits = []
        line_date = ml.get('date')
        if line_date:
            bits.append(
                line_date.isoformat()
                if hasattr(line_date, 'isoformat') else str(line_date)
            )
        label = ml.get('line_label') or ml.get('move_name') or '/'
        bits.append(label)
        return " ".join(b for b in bits if b)


    @api.model
    def _book_balance(
        self, journal, date_to, company_ids, posted_only, options,
        currency=None,
    ):
        account = journal.default_account_id
        if not account:
            return 0.0
        query = MoveLineQuery(self.env, company_ids=company_ids)
        query.where_accounts([account.id])
        query.where_journals([journal.id])
        query.where_date_range(date_to=date_to)
        if posted_only:
            query.where_posted_only()
        query.select_field('currency_id')
        query.select(
            SQL("COALESCE(SUM(aml.amount_currency), 0)"), 'balance')
        query.group_by('currency_id')
        rows = query.execute()
        if not rows:
            return 0.0
        currency = currency or (
            journal.currency_id or journal.company_id.currency_id)
        wrong_currency = [
            row for row in rows
            if row.get('currency_id') != currency.id
            and not currency.is_zero(float(row.get('balance') or 0.0))
        ]
        if wrong_currency:
            raise UserError(_(
                "Bank journal %(journal)s contains default-account entries "
                "outside its journal currency. Correct those journal items "
                "before rerunning the reconciliation proof.",
                journal=journal.display_name,
            ))
        return self._eh_round_monetary(
            sum(
                float(row.get('balance') or 0.0)
                for row in rows
                if row.get('currency_id') == currency.id
            ),
            currency=currency,
        )


    @api.model
    def _proof_line(self, line_id, name, amount, kind, currency=None):
        return {
            'id': line_id,
            'name': name,
            'level': 1,
            'columns': [
                {
                    'expression_label': 'amount',
                    'value': self._eh_round_monetary(
                        amount, currency=currency),
                },
            ],
            'unfoldable': False,
            'meta': {'kind': kind},
        }


    @api.model
    def get_drilldown_action(self, options, line_id):
        if not line_id or not isinstance(line_id, str):
            return None
        if not line_id.startswith('outstanding-'):
            return None
        try:
            ml_id = int(line_id.split('-', 1)[1])
        except (ValueError, IndexError):
            return None
        return {
            'type': 'ir.actions.act_window',
            'name': _("Journal Item"),
            'res_model': 'account.move.line',
            'view_mode': 'list,form',
            'views': [(False, 'list'), (False, 'form')],
            'domain': [('id', '=', ml_id)],
        }
