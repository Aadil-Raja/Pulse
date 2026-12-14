import math

from odoo import _, fields
from odoo.exceptions import UserError
from odoo.tools import SQL


class CurrencyTable:
    def __init__(self, env, company_ids, presentation_currency_id=None,
                 as_of_date=None, rate_map=None):
        self.env = env
        self.company_ids = tuple(
            int(c) for c in (company_ids or ()) if c is not None
        )
        if presentation_currency_id:
            self.presentation_currency_id = int(presentation_currency_id)
        else:
            self.presentation_currency_id = (
                env.company.currency_id.id if env is not None else False
            )
        self.as_of_date = (
            fields.Date.to_date(as_of_date) if as_of_date else None
        )
        self.fallback_flags = []
        self._rate_date_map = {}
        self._rate_map = dict(rate_map) if rate_map is not None else None
        self._seeded = rate_map is not None
        self._is_monocurrency = None


    @property
    def is_monocurrency(self):
        if self._is_monocurrency is not None:
            return self._is_monocurrency
        result = self._compute_is_monocurrency()
        self._is_monocurrency = result
        return result

    def _compute_is_monocurrency(self):
        if not self.presentation_currency_id:
            return True
        try:
            companies = self.env['res.company'].sudo().browse(
                list(self.company_ids))
            currency_ids = set(companies.mapped('currency_id').ids)
        except Exception:
            return True
        if not currency_ids:
            return True
        return currency_ids == {self.presentation_currency_id}


    def _seed_rates(self):
        if self._seeded:
            return
        rate_map = {}
        Currency = self.env['res.currency'].sudo()
        presentation = Currency.browse(self.presentation_currency_id)
        companies = self.env['res.company'].sudo().browse(
            list(self.company_ids))
        for company in companies:
            company_currency = company.currency_id
            if not company_currency or not presentation:
                raise UserError(_(
                    "Cannot translate %(company)s because its source or "
                    "presentation currency is missing.",
                    company=company.display_name,
                ))
            if company_currency.id == self.presentation_currency_id:
                rate_map[company.id] = 1.0
                continue
            rate = self._resolve_company_rate(
                company_currency, presentation, company)
            rate_map[company.id] = rate
        self._rate_map = rate_map
        self._seeded = True

    def _resolve_company_rate(self, company_currency, presentation, company):
        if not self.as_of_date:
            raise UserError(_(
                "A report end date is required for presentation-currency "
                "translation."
            ))
        rate_record = self._strict_target_rate_record(presentation, company)
        rate = self.env['res.currency']._get_conversion_rate(
            company_currency, presentation, company, self.as_of_date,
        )
        try:
            rate = float(rate)
        except (TypeError, ValueError, OverflowError) as exc:
            raise UserError(self._invalid_rate_message(
                company_currency, presentation, company,
            )) from exc
        if not math.isfinite(rate) or rate <= 0.0:
            raise UserError(self._invalid_rate_message(
                company_currency, presentation, company,
            ))
        self._rate_date_map[company.id] = fields.Date.to_string(
            rate_record.name,
        )
        return rate

    def _strict_target_rate_record(self, presentation, company):
        root_company = getattr(company, 'root_id', False) or company
        rate_record = self.env['res.currency.rate'].sudo().search([
            ('currency_id', '=', presentation.id),
            ('company_id', 'in', [False, root_company.id]),
            ('name', '<=', self.as_of_date),
        ], order='company_id, name desc', limit=1)
        try:
            value = float(rate_record.rate) if rate_record else 0.0
            valid = math.isfinite(value) and value > 0.0
        except (TypeError, ValueError, OverflowError):
            valid = False
        if not valid:
            company_currency = company.currency_id
            raise UserError(self._invalid_rate_message(
                company_currency, presentation, company,
            ))
        return rate_record

    def _invalid_rate_message(self, company_currency, presentation, company):
        return _(
            "No valid %(source_name)s to %(target)s exchange rate exists for "
            "%(company)s on or before %(date)s. Add a dated rate, then rerun "
            "the report.",
            source_name=company_currency.display_name,
            target=presentation.display_name,
            company=company.display_name,
            date=fields.Date.to_string(self.as_of_date),
        )

    def _validate_injected_rates(self):
        rate_map = self._rate_map or {}
        for company_id in self.company_ids:
            try:
                value = float(rate_map[company_id])
                valid = math.isfinite(value) and value > 0.0
            except (KeyError, TypeError, ValueError, OverflowError):
                valid = False
            if not valid:
                raise UserError(_(
                    "Currency conversion rate is missing or invalid for "
                    "company %(company_id)s.",
                    company_id=company_id,
                ))

    @property
    def rate_map(self):
        if not self._seeded:
            self._seed_rates()
        self._validate_injected_rates()
        return dict(self._rate_map or {})

    @property
    def rate_date_map(self):
        if not self.is_monocurrency and not self._seeded:
            self._seed_rates()
        return dict(self._rate_date_map)

    def translation_metadata(self):
        if self.is_monocurrency:
            return {}
        self.rate_map
        return {
            'currency_translation_policy': 'closing_spot',
            'currency_translation_as_of_date': fields.Date.to_string(
                self.as_of_date,
            ),
            'currency_translation_rate_dates': {
                str(company_id): rate_date
                for company_id, rate_date in self.rate_date_map.items()
            },
        }

    def period_metadata(self, label):
        metadata = self.translation_metadata()
        if not metadata:
            return None
        return {
            'label': label,
            'policy': metadata['currency_translation_policy'],
            'as_of_date': metadata['currency_translation_as_of_date'],
            'rate_dates': metadata['currency_translation_rate_dates'],
        }


    def join_sql(self, aml_alias='aml'):
        if self.is_monocurrency:
            return SQL("")
        rate_map = self.rate_map
        if not rate_map:
            return SQL("")
        value_rows = []
        for company_id in self.company_ids:
            rate = rate_map[company_id]
            value_rows.append(SQL("(%s, %s)", int(company_id), float(rate)))
        values_clause = SQL(", ").join(value_rows)
        alias = aml_alias if (
            isinstance(aml_alias, str) and aml_alias.isidentifier()
        ) else 'aml'
        return SQL(
            "JOIN (VALUES %s) AS ct (company_id, rate) "
            "ON ct.company_id = %s.company_id",
            values_clause, SQL.identifier(alias),
        )

    def rate_expr(self):
        if self.is_monocurrency:
            return SQL("1")
        return SQL("ct.rate")
