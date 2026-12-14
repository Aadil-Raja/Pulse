import re

from odoo.release import version_info
from odoo.tools import SQL

_ACCOUNT_CODE_JSONB = version_info[0] >= 18
_ACCOUNT_NAME_JSONB = version_info[0] >= 17


_AML_FIELDS = frozenset({
    'id', 'move_id', 'account_id', 'journal_id', 'partner_id',
    'company_id', 'currency_id', 'date', 'date_maturity',
    'debit', 'credit', 'balance', 'amount_currency',
    'amount_residual', 'amount_residual_currency',
    'name', 'ref', 'sequence',
    'reconciled', 'full_reconcile_id', 'matching_number',
    'tax_line_id', 'analytic_distribution',
    'parent_state',
})

_ACCOUNT_FIELDS = frozenset({
    'id', 'code', 'name', 'account_type', 'reconcile',
})

_IDENTIFIER_RE = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*$')


class MoveLineQueryError(ValueError):
    pass


class MoveLineQuery:
    def __init__(self, env, company_ids, currency_table=None,
                 presentation_currency_id=None):
        if not company_ids:
            raise MoveLineQueryError(
                "MoveLineQuery requires at least one company id"
            )
        self.env = env
        self.company_ids = tuple(int(c) for c in company_ids)
        self._select_exprs = []
        self._select_aliases = []
        self._wheres = []
        self._joined_tables = set()
        self._group_by_exprs = []
        self._order_by_exprs = []
        self._limit = None
        self._offset = 0
        self._include_cancelled = False
        self._posted_only = False
        self._analytic_account_ids = set()
        self._analytic_column_account_ids = None
        self.currency_table = currency_table
        self.presentation_currency_id = presentation_currency_id


    def select(self, expr, alias):
        if not isinstance(expr, SQL):
            raise MoveLineQueryError(
                "select(expr, alias) expects expr to be a SQL instance"
            )
        if not isinstance(alias, str) or not _IDENTIFIER_RE.match(alias):
            raise MoveLineQueryError(
                f"alias must be alphanumeric and underscore starting with a "
                f"letter or underscore, got {alias!r}"
            )
        self._select_exprs.append(expr)
        self._select_aliases.append((alias, SQL.identifier(alias)))
        return self

    def select_field(self, field_name, alias=None):
        if field_name not in _AML_FIELDS:
            raise MoveLineQueryError(
                f"unknown account_move_line field {field_name!r}"
            )
        return self.select(SQL("aml.%s" % field_name), alias or field_name)

    def select_account_field(self, field_name, alias=None):
        if field_name not in _ACCOUNT_FIELDS:
            raise MoveLineQueryError(
                f"unknown account_account field {field_name!r}"
            )
        self._joined_tables.add('account_account')
        if field_name == 'code':
            expr = self._account_code_sql()
        elif field_name == 'name':
            expr = self._translated_account_name_sql()
        else:
            expr = SQL("acc.%s" % field_name)
        return self.select(expr, alias or f"account_{field_name}")


    def join_account(self):
        self._joined_tables.add('account_account')
        return self

    def join_journal(self):
        self._joined_tables.add('account_journal')
        return self

    def join_partner(self):
        self._joined_tables.add('res_partner')
        return self

    def select_balance_sum(self, alias='balance'):
        return self._select_dynamic(
            lambda: SQL(
                "SUM(%s)", self._analytic_weighted(SQL("aml.balance")),
            ),
            alias,
        )

    def select_debit_sum(self, alias='debit'):
        return self._select_dynamic(
            lambda: SQL(
                "SUM(%s)", self._analytic_weighted(SQL("aml.debit")),
            ),
            alias,
        )

    def select_credit_sum(self, alias='credit'):
        return self._select_dynamic(
            lambda: SQL(
                "SUM(%s)", self._analytic_weighted(SQL("aml.credit")),
            ),
            alias,
        )

    def select_count(self, alias='line_count'):
        return self.select(SQL("COUNT(aml.id)"), alias)


    def _has_currency_conversion(self):
        ct = self.currency_table
        return bool(ct is not None and not ct.is_monocurrency)

    def _balance_expr(self):
        if self._has_currency_conversion():
            return SQL("(aml.balance) * %s", self.currency_table.rate_expr())
        return SQL("aml.balance")

    def _debit_expr(self):
        if self._has_currency_conversion():
            return SQL("(aml.debit) * %s", self.currency_table.rate_expr())
        return SQL("aml.debit")

    def _credit_expr(self):
        if self._has_currency_conversion():
            return SQL("(aml.credit) * %s", self.currency_table.rate_expr())
        return SQL("aml.credit")

    def select_balance_sum_converted(self, alias='balance'):
        return self._select_dynamic(
            lambda: SQL(
                "SUM(%s)", self._analytic_weighted(self._balance_expr()),
            ),
            alias,
        )

    def select_debit_sum_converted(self, alias='debit'):
        return self._select_dynamic(
            lambda: SQL(
                "SUM(%s)", self._analytic_weighted(self._debit_expr()),
            ),
            alias,
        )

    def select_credit_sum_converted(self, alias='credit'):
        return self._select_dynamic(
            lambda: SQL(
                "SUM(%s)", self._analytic_weighted(self._credit_expr()),
            ),
            alias,
        )

    def select_balance_converted(self, alias='balance'):
        return self._select_dynamic(
            lambda: self._analytic_weighted(self._balance_expr()), alias,
        )

    def select_debit_converted(self, alias='debit'):
        return self._select_dynamic(
            lambda: self._analytic_weighted(self._debit_expr()), alias,
        )

    def select_credit_converted(self, alias='credit'):
        return self._select_dynamic(
            lambda: self._analytic_weighted(self._credit_expr()), alias,
        )

    def _select_dynamic(self, expression_factory, alias):
        if not isinstance(alias, str) or not _IDENTIFIER_RE.match(alias):
            raise MoveLineQueryError(
                f"alias must be alphanumeric and underscore starting with a "
                f"letter or underscore, got {alias!r}"
            )
        self._select_exprs.append(expression_factory)
        self._select_aliases.append((alias, SQL.identifier(alias)))
        return self

    def _analytic_weight_sql(self):
        allocation_ids = (
            self._analytic_column_account_ids
            if self._analytic_column_account_ids is not None
            else self._analytic_account_ids
        )
        if not allocation_ids:
            return SQL("1.0")
        keys = [str(i) for i in sorted(allocation_ids)]
        return SQL(
            "COALESCE(("
            "SELECT SUM(CASE "
            "WHEN string_to_array(analytic_part.key, ',') && %s::text[] "
            "AND jsonb_typeof(analytic_part.value) = 'number' "
            "THEN (analytic_part.value #>> '{}')::numeric ELSE 0 END) "
            "FROM jsonb_each(CASE "
            "WHEN jsonb_typeof(aml.analytic_distribution) = 'object' "
            "THEN aml.analytic_distribution ELSE '{}'::jsonb END"
            ") AS analytic_part(key, value)"
            "), 0.0) / 100.0",
            keys,
        )

    def _analytic_weighted(self, expression):
        allocation_ids = (
            self._analytic_column_account_ids
            if self._analytic_column_account_ids is not None
            else self._analytic_account_ids
        )
        if not allocation_ids:
            return expression
        return SQL("(%s) * (%s)", expression, self._analytic_weight_sql())


    def where_date_range(self, date_from=None, date_to=None):
        if date_from:
            self._wheres.append(SQL("aml.date >= %s", date_from))
        if date_to:
            self._wheres.append(SQL("aml.date <= %s", date_to))
        return self

    def where_journals(self, journal_ids):
        ids = tuple(int(i) for i in (journal_ids or ()))
        if ids:
            self._wheres.append(SQL("aml.journal_id IN %s", ids))
        return self

    def where_accounts(self, account_ids):
        ids = tuple(int(i) for i in (account_ids or ()))
        if ids:
            self._wheres.append(SQL("aml.account_id IN %s", ids))
        return self

    def where_account_codes(self, prefixes):
        prefixes = list(prefixes or ())
        if not prefixes:
            return self
        self._joined_tables.add('account_account')
        clauses = []
        for prefix in prefixes:
            literal = str(prefix).replace('\\', '\\\\')
            literal = literal.replace('%', '\\%').replace('_', '\\_')
            clauses.append(self._account_code_like_sql(literal + '%'))
        joined = SQL(" OR ").join(clauses)
        self._wheres.append(SQL("(%s)", joined))
        return self

    def where_account_types(self, types):
        types = tuple(types or ())
        if types:
            self._joined_tables.add('account_account')
            self._wheres.append(SQL("acc.account_type IN %s", types))
        return self

    def where_partners(self, partner_ids):
        ids = tuple(int(i) for i in (partner_ids or ()))
        if ids:
            self._wheres.append(SQL("aml.partner_id IN %s", ids))
        return self

    def where_analytic_accounts(self, analytic_account_ids):
        ids = tuple(int(i) for i in (analytic_account_ids or ()))
        if not ids:
            return self
        self._analytic_account_ids.update(ids)
        return self._where_analytic_membership(ids)

    def _where_analytic_membership(self, analytic_account_ids):
        ids = tuple(int(i) for i in (analytic_account_ids or ()))
        if not ids:
            return self
        keys = [str(i) for i in ids]
        self._wheres.append(SQL(
            "((jsonb_typeof(aml.analytic_distribution) = 'object' "
            "AND aml.analytic_distribution ?| %s) "
            "OR EXISTS ("
            "SELECT 1 "
            "FROM jsonb_object_keys(CASE "
            "WHEN jsonb_typeof(aml.analytic_distribution) = 'object' "
            "THEN aml.analytic_distribution ELSE '{}'::jsonb END"
            ") AS analytic_key(key) "
            "WHERE string_to_array(analytic_key.key, ',') && %s::text[]"
            "))",
            keys,
            keys,
        ))
        return self

    def where_analytic_column_accounts(
        self, analytic_account_ids, require_match=True,
    ):
        ids = tuple(int(i) for i in (analytic_account_ids or ()))
        self._analytic_column_account_ids = set(ids)
        if not ids:
            if require_match:
                self._wheres.append(SQL("FALSE"))
            return self
        return self._where_analytic_membership(ids)

    def _analytic_account_ids_for_plans(self, plan_ids):
        ids = tuple(int(i) for i in (plan_ids or ()))
        if not ids:
            return []
        cr = self.env.cr
        cr.execute(
            "WITH RECURSIVE selected_plans(id) AS ("
            " SELECT id FROM account_analytic_plan WHERE id IN %s"
            " UNION ALL"
            " SELECT child.id FROM account_analytic_plan child"
            " JOIN selected_plans parent ON child.parent_id = parent.id"
            ")"
            " SELECT DISTINCT account.id"
            " FROM account_analytic_account account"
            " JOIN selected_plans plan ON plan.id = account.plan_id",
            (ids,),
        )
        return [row[0] for row in cr.fetchall()]

    def where_analytic_plans(self, plan_ids):
        ids = tuple(int(i) for i in (plan_ids or ()))
        if not ids:
            return self
        account_ids = self._analytic_account_ids_for_plans(ids)
        if not account_ids:
            self._wheres.append(SQL("FALSE"))
            return self
        return self.where_analytic_accounts(account_ids)

    def where_analytic_column_plans(self, plan_ids, require_match=True):
        ids = tuple(int(i) for i in (plan_ids or ()))
        account_ids = self._analytic_account_ids_for_plans(ids)
        return self.where_analytic_column_accounts(
            account_ids,
            require_match=require_match,
        )

    def where_posted_only(self, posted=True):
        self._posted_only = bool(posted)
        return self

    def where_include_cancelled(self, include=True):
        self._include_cancelled = bool(include)
        return self

    def where_raw(self, sql_fragment):
        if not isinstance(sql_fragment, SQL):
            raise MoveLineQueryError("where_raw expects a SQL instance")
        self._wheres.append(sql_fragment)
        return self


    def group_by(self, *fields):
        for f in fields:
            if isinstance(f, str):
                if f not in _AML_FIELDS:
                    raise MoveLineQueryError(f"unknown groupable field {f!r}")
                self._group_by_exprs.append(SQL("aml.%s" % f))
            elif isinstance(f, SQL):
                self._group_by_exprs.append(f)
            else:
                raise MoveLineQueryError(
                    f"group_by expects str or SQL, got {type(f).__name__}"
                )
        return self

    def order_by(self, expr, direction='ASC'):
        direction = (direction or 'ASC').upper()
        if direction not in ('ASC', 'DESC'):
            raise MoveLineQueryError(
                f"direction must be ASC or DESC, got {direction!r}"
            )
        if isinstance(expr, str):
            if expr not in _AML_FIELDS:
                raise MoveLineQueryError(f"unknown orderable field {expr!r}")
            expr_sql = SQL("aml.%s" % expr)
        elif isinstance(expr, SQL):
            expr_sql = expr
        else:
            raise MoveLineQueryError(
                f"order_by expects str or SQL, got {type(expr).__name__}"
            )
        self._order_by_exprs.append(SQL("%s " + direction, expr_sql))
        return self

    def order_by_account_field(self, field_name, direction='ASC'):
        if field_name not in _ACCOUNT_FIELDS:
            raise MoveLineQueryError(
                f"unknown account_account field {field_name!r}"
            )
        self._joined_tables.add('account_account')
        if field_name == 'code':
            expr = self._account_code_sql()
        elif field_name == 'name':
            expr = self._translated_account_name_sql()
        else:
            expr = SQL("acc.%s" % field_name)
        return self.order_by(expr, direction)

    def group_by_account_field(self, field_name):
        if field_name not in _ACCOUNT_FIELDS:
            raise MoveLineQueryError(
                f"unknown account_account field {field_name!r}"
            )
        self._joined_tables.add('account_account')
        if field_name == 'code':
            expr = self._account_code_sql()
        elif field_name == 'name':
            expr = self._translated_account_name_sql()
        else:
            expr = SQL("acc.%s" % field_name)
        self._group_by_exprs.append(expr)
        return self

    def _account_code_sql(self):
        if _ACCOUNT_CODE_JSONB:
            self._joined_tables.add('res_company')
            return SQL(
                "(acc.code_store ->> "
                "COALESCE(NULLIF(split_part(aml_company.parent_path, '/', 1), "
                "'')::int, aml.company_id)::text)"
            )
        return SQL("acc.code")

    def _account_code_like_sql(self, pattern):
        if _ACCOUNT_CODE_JSONB:
            self._joined_tables.add('res_company')
            return SQL(
                "(acc.code_store ->> "
                "COALESCE(NULLIF(split_part(aml_company.parent_path, '/', 1), "
                "'')::int, aml.company_id)::text) "
                "LIKE %s ESCAPE '\\'",
                pattern,
            )
        return SQL("acc.code LIKE %s ESCAPE '\\'", pattern)

    def _translated_account_name_sql(self):
        if not _ACCOUNT_NAME_JSONB:
            return SQL("acc.name")
        lang = self.env.lang or 'en_US'
        if lang == 'en_US':
            return SQL("(acc.name ->> 'en_US')")
        return SQL(
            "COALESCE(acc.name ->> %s, acc.name ->> 'en_US')", lang,
        )

    def limit(self, n):
        if n is not None:
            self._limit = int(n)
        return self

    def offset(self, n):
        if n:
            self._offset = int(n)
        return self


    def build(self):
        if not self._select_exprs:
            raise MoveLineQueryError(
                "MoveLineQuery requires at least one select() before build()"
            )

        select_parts = []
        for expr, (_alias_str, alias_sql) in zip(
            self._select_exprs, self._select_aliases,
        ):
            if callable(expr):
                expr = expr()
            if not isinstance(expr, SQL):
                raise MoveLineQueryError(
                    "internal select expression must resolve to SQL"
                )
            select_parts.append(SQL("%s AS %s", expr, alias_sql))
        select_clause = SQL(", ").join(select_parts)

        joins = []
        if 'account_account' in self._joined_tables:
            joins.append(SQL("JOIN account_account acc ON acc.id = aml.account_id"))
        if 'res_company' in self._joined_tables:
            joins.append(SQL(
                "JOIN res_company aml_company ON aml_company.id = aml.company_id"
            ))
        joins.append(SQL("JOIN account_move am ON am.id = aml.move_id"))
        if 'account_journal' in self._joined_tables:
            joins.append(SQL("JOIN account_journal aj ON aj.id = aml.journal_id"))
        if 'res_partner' in self._joined_tables:
            joins.append(SQL("LEFT JOIN res_partner p ON p.id = aml.partner_id"))
        if self._has_currency_conversion():
            ct_join = self.currency_table.join_sql('aml')
            if ct_join.code.strip():
                joins.append(ct_join)
        joins_clause = SQL(" ").join(joins)

        wheres = [SQL("aml.company_id IN %s", self.company_ids)]
        if self._posted_only:
            wheres.append(SQL("am.state = %s", 'posted'))
        elif not self._include_cancelled:
            wheres.append(SQL("am.state != %s", 'cancel'))
        wheres.extend(self._wheres)
        where_clause = SQL(" AND ").join(wheres)

        sql = SQL(
            "SELECT %s FROM account_move_line aml %s WHERE %s",
            select_clause, joins_clause, where_clause,
        )

        if self._group_by_exprs:
            sql = SQL(
                "%s GROUP BY %s",
                sql, SQL(", ").join(self._group_by_exprs),
            )
        if self._order_by_exprs:
            sql = SQL(
                "%s ORDER BY %s",
                sql, SQL(", ").join(self._order_by_exprs),
            )
        if self._limit is not None:
            sql = SQL("%s LIMIT %s", sql, self._limit)
        if self._offset:
            sql = SQL("%s OFFSET %s", sql, self._offset)

        return sql

    def execute(self):
        self.env.flush_all()
        sql = self.build()
        cr = self.env.cr
        cr.execute(sql)
        column_keys = [alias for alias, _ in self._select_aliases]
        return [dict(zip(column_keys, row)) for row in cr.fetchall()]
