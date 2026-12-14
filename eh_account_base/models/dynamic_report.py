import copy
import hashlib
import json
import logging
import math

from odoo import _, api, fields, models
from odoo.exceptions import AccessError, UserError, ValidationError

from odoo.addons.eh_account_base.tools.currency_table import CurrencyTable
from odoo.addons.eh_account_base.tools.payload_codec import compress_payload
from odoo.addons.eh_account_base.tools.xlsx_writer import XlsxReportWriter

_logger = logging.getLogger(__name__)

_MAX_OPTIONS_DEPTH = 12
_MAX_OPTIONS_ITEMS = 20_000
_MAX_OPTION_TEXT = 32_768
_MAX_EXPAND_LINE_ID = 512
_MAX_EXPAND_PAGE_SIZE = 500
_MAX_EXPAND_OFFSET = 100_000
_MAX_ANALYTIC_DRILLDOWN_EXPRESSION = 512
_EH_REPORT_CACHE_SCHEMA_VERSION = 4


class EhAccountDynamicReport(models.Model):
    _name = 'eh.account.dynamic.report'
    _description = "Dynamic accounting report"
    _order = 'sequence, name'

    code = fields.Char(required=True, copy=False, index=True)
    name = fields.Char(required=True, translate=True)
    handler_model = fields.Char(
        required=True,
        help="Odoo abstract model name implementing the report handler.",
    )
    sequence = fields.Integer(default=10)
    active = fields.Boolean(default=True)
    description = fields.Text(translate=True)

    _sql_constraints = [
        ('unique_code', 'unique(code)', 'Report code must be unique.'),
    ]

    _EH_CACHE_DEFINITION_FIELDS = frozenset({
        'code', 'name', 'handler_model', 'description', 'active',
    })
    _EH_ACL_SENSITIVE_HANDLERS = frozenset({
        'eh.account.dynamic.report.handler.analytic_balance',
    })

    def _eh_invalidate_definition_cache(self):
        self.env['res.company'].sudo()._eh_bump_global_report_version()

    @api.model_create_multi
    def create(self, vals_list):
        reports = super().create(vals_list)
        reports._eh_invalidate_definition_cache()
        return reports

    def write(self, vals):
        result = super().write(vals)
        if self._EH_CACHE_DEFINITION_FIELDS.intersection(vals):
            self._eh_invalidate_definition_cache()
        return result

    def unlink(self):
        invalidate = bool(self)
        result = super().unlink()
        if invalidate:
            self._eh_invalidate_definition_cache()
        return result

    @api.constrains('handler_model')
    def _check_handler_model(self):
        for rec in self:
            if not rec.handler_model:
                raise ValidationError(_(
                    "Handler model is required for report %(code)r.",
                    code=rec.code,
                ))
            if rec.handler_model not in self.env.registry.models:
                raise ValidationError(_(
                    "Unknown handler model %(model)r for report %(code)r. "
                    "Did you forget to install the addon that provides "
                    "the handler?",
                    model=rec.handler_model,
                    code=rec.code,
                ))

    @api.model
    def get_by_code(self, code):
        report = self.search([('code', '=', code)], limit=1)
        if not report:
            raise UserError(_("Unknown report code: %s") % code)
        return report

    def get_default_options(self):
        self.ensure_one()
        self._eh_check_access('read')
        return self.env[self.handler_model].build_default_options()

    def action_open_run_wizard(self):
        self.ensure_one()
        self._eh_check_access('read')
        action = self.env.ref(
            'eh_account_base.action_eh_account_report_wizard',
        ).read()[0]
        action['context'] = {
            'default_report_id': self.id,
            'allowed_company_ids': self.env.companies.ids,
        }
        return action

    def _eh_apply_presentation_currency(self, payload, options, company_ids):
        target_id = options.get('presentation_currency_id')
        if not target_id:
            return payload
        target = self.env['res.currency'].browse(int(target_id)).exists()
        if not target:
            return payload
        if (payload.get('meta') or {}).get(
                'presentation_currency_converted'):
            payload['currency'] = {
                'id': target.id, 'name': target.name,
                'symbol': target.symbol, 'position': target.position,
                'decimal_places': target.decimal_places,
            }
            payload.setdefault('meta', {})[
                'presentation_currency_id'] = target.id
            return payload
        primary_company_id = options.get('primary_company_id')
        fallback_company_id = company_ids[0] if company_ids else self.env.company.id
        company = self.env['res.company'].browse(
            int(primary_company_id or fallback_company_id)
        )
        source = company.currency_id
        if not source or target == source:
            return payload

        date_block = options.get('date') or {}
        date_to = date_block.get('date_to')
        if isinstance(date_to, str):
            date_to = fields.Date.from_string(date_to)
        date_to = date_to or fields.Date.context_today(self)
        currency_table = CurrencyTable(
            self.env,
            company_ids=[company.id],
            presentation_currency_id=target.id,
            as_of_date=date_to,
        )
        rate = currency_table.rate_map[company.id]

        def convert(value):
            return target.round(value * rate)

        def convert_monetary(value):
            if isinstance(value, bool):
                return value
            if isinstance(value, (int, float)):
                return convert(value)
            if isinstance(value, dict):
                return {
                    key: convert_monetary(item)
                    for key, item in value.items()
                }
            if isinstance(value, list):
                return [convert_monetary(item) for item in value]
            return value

        column_figure_types = {
            col.get('expression_label'): col.get('figure_type', 'string')
            for col in payload.get('columns', [])
            if col.get('expression_label')
        }
        for line in payload.get('lines', []):
            for col in line.get('columns', []):
                figure_type = (
                    col.get('figure_type')
                    or column_figure_types.get(
                        col.get('expression_label'), 'string',
                    )
                )
                if figure_type == 'monetary' and isinstance(
                        col.get('value'), (int, float)):
                    col['value'] = convert(col['value'])
        total_figure_types = dict(column_figure_types)
        total_figure_types.update(
            (payload.get('meta') or {}).get('total_figure_types') or {},
        )
        for line in payload.get('lines', []):
            line_types = {
                col.get('figure_type')
                or column_figure_types.get(
                    col.get('expression_label'), 'string',
                )
                for col in line.get('columns', [])
                if isinstance(col, dict)
                and isinstance(col.get('value'), (int, float))
                and not isinstance(col.get('value'), bool)
            }
            if 'monetary' in line_types:
                line_type = 'monetary'
            elif len(line_types) == 1:
                line_type = next(iter(line_types))
            else:
                continue
            for semantic_key in (
                line.get('id'),
                (line.get('meta') or {}).get('metric'),
                (line.get('meta') or {}).get('builder_line_code'),
            ):
                if semantic_key:
                    total_figure_types.setdefault(semantic_key, line_type)
        totals = payload.get('totals', {})
        for key, value in list(totals.items()):
            if total_figure_types.get(key) == 'monetary':
                totals[key] = convert_monetary(value)
        payload['currency'] = {
            'id': target.id, 'name': target.name, 'symbol': target.symbol,
            'position': target.position,
            'decimal_places': target.decimal_places,
        }
        meta = payload.setdefault('meta', {})
        meta['presentation_currency_id'] = target.id
        meta['presentation_currency_converted'] = True
        meta.update(currency_table.translation_metadata())
        return payload

    def _eh_assert_currency_scope_supported(self, payload, company_ids):
        companies = self.env['res.company'].sudo().browse(company_ids)
        currency_ids = set(companies.mapped('currency_id').ids)
        if len(currency_ids) <= 1:
            return
        if (payload.get('meta') or {}).get(
                'presentation_currency_converted'):
            return
        raise UserError(_(
            "Report %(report)s cannot combine companies with different "
            "ledger currencies without handler-level conversion. Select "
            "one currency scope, or choose a report that supports "
            "consolidated presentation currency.",
            report=self.name,
        ))

    def _eh_normalize_fold(self, payload, options):
        self.ensure_one()
        options = options or {}
        if not options.get('lazy_expand') or options.get('eager_expand'):
            return payload
        try:
            lines = payload.get('lines')
            if not isinstance(lines, list):
                return payload
            parents_with_children = set()
            for line in lines:
                if not isinstance(line, dict):
                    continue
                parent_id = line.get('parent_id')
                if parent_id:
                    parents_with_children.add(parent_id)
            for line in lines:
                if not isinstance(line, dict):
                    continue
                if line.get('lazy') is True:
                    continue
                if line.get('id') in parents_with_children:
                    line['unfoldable'] = True
                    if 'unfolded' not in line:
                        line['unfolded'] = True
                else:
                    line['unfoldable'] = False
        except Exception:
            _logger.exception(
                "fold normalization failed for report %s; lines unchanged",
                self.code,
            )
        return payload

    def _eh_clamp_company_ids(self, company_ids):
        allowed = set(self.env.user.company_ids.ids)
        seen = set()
        requested = []
        for c in company_ids or ():
            cid = int(c)
            if cid not in seen:
                seen.add(cid)
                requested.append(cid)
        forbidden = [c for c in requested if c not in allowed]
        if forbidden:
            raise AccessError(_(
                "Report %(code)s was requested for companies you are not "
                "allowed to access (%(ids)s).",
                code=self.code,
                ids=', '.join(str(c) for c in forbidden),
            ))
        return requested or [self.env.company.id]

    def _eh_effective_options(self, options):
        self.ensure_one()
        if not isinstance(options, dict):
            raise UserError(_("Report options must be a dictionary."))
        self._eh_validate_options_budget(options)
        effective = copy.deepcopy(options)
        requested = (
            effective.get('company_ids')
            or list(self.env.context.get(
                'allowed_company_ids', [self.env.company.id],
            ))
        )
        company_ids = sorted(set(self._eh_clamp_company_ids(requested)))
        raw_primary = effective.get('primary_company_id')
        primary_company_id = (
            int(raw_primary)
            if raw_primary
            else (
                self.env.company.id
                if self.env.company.id in company_ids
                else company_ids[0]
            )
        )
        if primary_company_id not in company_ids:
            raise AccessError(_(
                "Primary company %(primary)s is outside report company "
                "scope %(scope)s.",
                primary=primary_company_id,
                scope=', '.join(str(company_id) for company_id in company_ids),
            ))
        effective['company_ids'] = company_ids
        effective['primary_company_id'] = primary_company_id
        effective['_cache_context'] = {
            'uid': self.env.uid,
            'lang': self.env.lang or 'en_US',
            'tz': (
                self.env.context.get('tz')
                or self.env.user.tz
                or 'UTC'
            ),
            'engine_schema': _EH_REPORT_CACHE_SCHEMA_VERSION,
        }
        return effective, company_ids

    @api.model
    @api.private
    def _eh_validate_options_budget(self, options):
        seen = set()
        item_count = 0
        stack = [(options, 0)]
        while stack:
            value, depth = stack.pop()
            if depth > _MAX_OPTIONS_DEPTH:
                raise UserError(_("Report options are nested too deeply."))
            if isinstance(value, str):
                if len(value) > _MAX_OPTION_TEXT:
                    raise UserError(_("A report option text value is too long."))
                continue
            if not isinstance(value, (dict, list, tuple, set)):
                continue
            marker = id(value)
            if marker in seen:
                continue
            seen.add(marker)
            if isinstance(value, dict):
                item_count += len(value)
                children = list(value.items())
                for key, child in children:
                    stack.append((key, depth + 1))
                    stack.append((child, depth + 1))
            else:
                item_count += len(value)
                stack.extend((child, depth + 1) for child in value)
            if item_count > _MAX_OPTIONS_ITEMS:
                raise UserError(_("Report options contain too many values."))

    def _eh_outer_move_version(self, company_ids):
        companies = self.env['res.company'].sudo().browse(company_ids)
        companies.invalidate_recordset(['eh_move_version'])
        return sum(companies.mapped('eh_move_version'))

    def render(self, options, result_format='json', use_cache=True):
        if result_format != 'json':
            raise UserError(_(
                "Use the dedicated XLSX or PDF renderer for binary output."
            ))
        return self._eh_render_result(
            options,
            result_format='json',
            use_cache=use_cache,
        )

    @api.private
    def _eh_finalize_rendered_result(self, payload, result_builder=None):
        if result_builder is None:
            return payload, False
        content = result_builder(payload)
        if not isinstance(content, (bytes, bytearray)):
            raise UserError(_(
                "A report export renderer must return binary content."
            ))
        content = bytes(content)
        return content, hashlib.sha256(content).hexdigest()

    @api.private
    def _eh_render_result(self, options, result_format='json', use_cache=True,
                          result_builder=None, persist_payload=True):
        if result_format == 'json':
            if result_builder is not None:
                raise ValueError(
                    "JSON report rendering cannot use a binary builder"
                )
        elif (
            result_format not in ('xlsx', 'pdf')
            or not callable(result_builder)
        ):
            raise ValueError("Binary report rendering requires a format builder")
        self.ensure_one()
        self._eh_check_access('read')
        Execution = self.env['eh.account.report.execution']

        effective_options, company_ids = self._eh_effective_options(options)
        handler = self.env[self.handler_model].with_context(
            eh_report_code=self.code,
        )
        effective_options = handler.normalize_options(effective_options)

        canonical = Execution._canonicalise_options(effective_options)
        options_hash = Execution._hash_string(
            json.dumps(canonical, sort_keys=True, default=str)
        )

        outer_version = self._eh_outer_move_version(company_ids)
        execution = Execution.start_execution(
            report_code=self.code,
            name=self.name,
            options=effective_options,
            company_ids=company_ids,
            result_format=result_format,
            move_version_at_start=outer_version,
        )

        try:
            cache_eligible = bool(
                persist_payload
                and
                outer_version == execution.move_version_at_start
                and self.handler_model not in self._EH_ACL_SENSITIVE_HANDLERS
            )
            if use_cache and cache_eligible:
                cached = Execution.find_cached(
                    self.code,
                    options_hash,
                    company_ids,
                    move_version_at_start=execution.move_version_at_start,
                )
                if cached:
                    payload = cached._load_trusted_payload()
                    if payload is not None:
                        self._eh_assert_currency_scope_supported(
                            payload, company_ids,
                        )
                        payload['execution_id'] = execution.id
                        payload['from_cache'] = True
                        self._eh_apply_annotations(
                            payload, company_ids, effective_options,
                        )
                        rendered_result, result_hash = (
                            self._eh_finalize_rendered_result(
                                payload, result_builder,
                            )
                        )
                        completed = execution.complete_execution(
                            row_count=len(payload.get('lines', [])),
                            result_hash=result_hash,
                            served_from_execution_id=cached.id,
                            cache_eligible=True,
                        )
                        if completed:
                            _logger.info(
                                "Report %s cache HIT served_by=%s source=%s",
                                self.code, execution.id, cached.id,
                            )
                            return rendered_result

            outer_version = self._eh_outer_move_version(company_ids)
            execution.refresh_execution_snapshot(outer_version)
            cache_eligible = (
                cache_eligible
                and execution._current_move_version() == outer_version
            )
            payload = handler.compute(effective_options)
            self._eh_assert_currency_scope_supported(payload, company_ids)
            self._eh_normalize_fold(payload, effective_options)
            self._eh_apply_presentation_currency(
                payload, effective_options, company_ids,
            )
            if 'currency' not in payload:
                payload['currency'] = handler.resolve_currency_info(
                    effective_options,
                )
            row_count = len(payload.get('lines', []))
            compressed = (
                compress_payload(payload) if persist_payload else None
            )
            payload['execution_id'] = execution.id
            payload['from_cache'] = False
            self._eh_apply_annotations(
                payload, company_ids, effective_options,
            )
            rendered_result, result_hash = self._eh_finalize_rendered_result(
                payload, result_builder,
            )
            completion_vals = {
                'row_count': row_count,
                'result_hash': result_hash,
                'cache_eligible': cache_eligible,
            }
            if persist_payload:
                completion_vals['result_payload'] = compressed
            execution.complete_execution(
                **completion_vals
            )
            return rendered_result
        except Exception as exc:
            try:
                durable_id = Execution.record_failure_durable(
                    report_code=self.code,
                    name=self.name,
                    options=effective_options,
                    company_ids=company_ids,
                    result_format=result_format,
                    error_message=str(exc),
                    move_version_at_start=execution.move_version_at_start,
                    definition_id=self.id,
                )
                if execution.state == 'running':
                    execution.fail_execution(str(exc))
                if durable_id:
                    _logger.info(
                        "Persisted durable failure audit %s for local "
                        "execution %s",
                        durable_id, execution.id,
                    )
            except Exception:
                _logger.exception(
                    "Could not persist report failure audit for execution %s",
                    execution.id,
                )
            raise

    def _eh_apply_annotations(self, payload, company_ids, options=None):
        self.ensure_one()
        from collections import defaultdict
        if 'show_annotations' in (options or {}) and not (options or {}).get(
                'show_annotations', True):
            return payload
        annotations = self.env['eh.account.report.annotation'].search([
            ('report_code', '=', self.code),
            ('company_id', 'in', list(company_ids)),
        ])
        if not annotations:
            return payload
        can_delete = self.env.user.has_group(
            'eh_account_base.group_eh_manager')
        by_key = defaultdict(list)
        for ann in annotations:
            by_key[(ann.line_id, ann.expression_label or False)].append({
                'id': ann.id,
                'text': ann.text,
                'author': ann.create_uid.name,
                'date': (ann.create_date.isoformat()
                         if ann.create_date else False),
                'can_delete': can_delete,
            })
        for line in payload.get('lines', []):
            line_id = line.get('id')
            if not line_id:
                continue
            row_notes = by_key.get((line_id, False))
            if row_notes:
                line.setdefault('meta', {})['annotations'] = row_notes
            for col in line.get('columns', []):
                cell_notes = by_key.get(
                    (line_id, col.get('expression_label')))
                if cell_notes:
                    col['annotations'] = cell_notes
        return payload

    def add_annotation(self, line_id, text, expression_label=False):
        self.ensure_one()
        self._eh_check_access('read')
        return self.env['eh.account.report.annotation'].create({
            'report_code': self.code,
            'line_id': line_id,
            'expression_label': expression_label or False,
            'text': text,
            'company_id': self.env.company.id,
        })

    def delete_annotation(self, annotation_id):
        self.ensure_one()
        self._eh_check_access('read')
        try:
            ann = self.env['eh.account.report.annotation'].browse(
                int(annotation_id)).exists()
        except (TypeError, ValueError):
            return False
        if not ann or ann.report_code != self.code:
            return False
        allowed_companies = self.env.companies.ids
        if ann.company_id.id not in allowed_companies:
            return False
        ann.unlink()
        return True

    def render_xlsx(self, options, use_cache=True):
        self.ensure_one()
        self._eh_check_access('read')
        options = dict(options, eager_expand=True)
        options.pop('lazy_expand', None)
        writer = XlsxReportWriter(report_name=self.name)
        return self._eh_render_result(
            options,
            result_format='xlsx',
            use_cache=use_cache,
            result_builder=writer.write_payload,
        )

    def export_xlsx_attachment(self, options):
        self.ensure_one()
        self._eh_check_access('read')
        content = self.render_xlsx(options)
        date_block = options.get('date') or {}
        filename = "%s_%s_to_%s.xlsx" % (
            self.code,
            date_block.get('date_from') or '',
            date_block.get('date_to') or '',
        )
        return self._eh_private_download_action(
            content=content,
            filename=filename,
            mimetype=(
                'application/vnd.openxmlformats-officedocument'
                '.spreadsheetml.sheet'
            ),
            options=options,
        )

    @api.private
    def _eh_private_download_action(
        self, content, filename, mimetype, options,
    ):
        import base64

        self.ensure_one()
        self._eh_check_access('read')
        effective_options, company_ids = self._eh_effective_options(
            options or {},
        )
        date_block = effective_options.get('date') or {}
        date_from = fields.Date.to_date(date_block.get('date_from'))
        date_to = fields.Date.to_date(date_block.get('date_to'))
        today = fields.Date.context_today(self)
        owner = self.env['eh.account.report.wizard'].create({
            'report_id': self.id,
            'period_preset': 'custom',
            'date_from': date_from or today,
            'date_to': date_to or date_from or today,
            'company_ids': [(6, 0, company_ids)],
        })
        safe_filename = str(filename or 'report').replace('/', '_').replace(
            '\\', '_',
        ).replace('\r', '_').replace('\n', '_')
        attachment = self.env['ir.attachment'].sudo().create({
            'name': safe_filename,
            'type': 'binary',
            'datas': base64.b64encode(content),
            'mimetype': mimetype,
            'res_model': owner._name,
            'res_id': owner.id,
        })
        return {
            'type': 'ir.actions.act_url',
            'url': '/web/content/%s?download=true' % attachment.id,
            'target': 'download',
        }

    def expand_line(self, options, line_id, offset=0, limit=None):
        self.ensure_one()
        self._eh_check_access('read')
        try:
            safe_offset = max(0, int(offset or 0))
        except (TypeError, ValueError):
            safe_offset = 0
        empty = {
            'child_lines': [], 'has_more': False,
            'next_offset': safe_offset, 'total_count': 0,
        }
        if (not isinstance(line_id, str)
                or len(line_id) > _MAX_EXPAND_LINE_ID
                or safe_offset > _MAX_EXPAND_OFFSET):
            return empty
        try:
            options, company_ids = self._eh_effective_options(options or {})
            handler = self.env[self.handler_model].with_context(
                eh_report_code=self.code,
            )
            requested_limit = (
                handler._resolve_expand_page_size(options)
                if limit is None else limit
            )
            try:
                safe_limit = int(requested_limit)
            except (TypeError, ValueError):
                safe_limit = 80
            safe_limit = max(1, min(safe_limit, _MAX_EXPAND_PAGE_SIZE))
            result = handler.expand_account_line(
                options, line_id, offset=safe_offset, limit=safe_limit,
            )
            if not isinstance(result, dict):
                return empty
            child_lines = result.get('child_lines') or []
            try:
                columns = []
                if hasattr(handler, '_build_columns'):
                    columns = handler._build_columns() or []
                sub_payload = {
                    'columns': columns,
                    'lines': child_lines,
                    'totals': {},
                    'meta': {
                        'presentation_currency_converted': bool(
                            result.get('presentation_currency_converted')),
                    },
                }
                self._eh_apply_presentation_currency(
                    sub_payload, options, company_ids)
                self._eh_apply_annotations(sub_payload, company_ids, options)
            except Exception:
                _logger.exception(
                    "expand_line presentation/annotation failed for %s %s",
                    self.code, line_id,
                )
            return {
                'child_lines': child_lines,
                'has_more': bool(result.get('has_more')),
                'next_offset': int(result.get('next_offset') or 0),
                'total_count': int(result.get('total_count') or 0),
            }
        except Exception:
            _logger.exception(
                "expand_line failed for report %s line %s; row stays collapsed",
                self.code, line_id,
            )
            return empty

    def get_drilldown_for_line(self, options, line_id):
        self.ensure_one()
        self._eh_check_access('read')
        options, _company_ids = self._eh_effective_options(options or {})
        handler = self.env[self.handler_model].with_context(
            eh_report_code=self.code,
        )
        return handler.get_drilldown_action(options, line_id)

    @api.private
    def _eh_bound_analytic_snapshot_cell(
        self, payload, line_id, expression_label, displayed_amount,
    ):
        self.ensure_one()
        columns = payload.get('columns') if isinstance(payload, dict) else None
        lines = payload.get('lines') if isinstance(payload, dict) else None
        currency = payload.get('currency') if isinstance(payload, dict) else None
        if (
            not isinstance(columns, list)
            or not isinstance(lines, list)
            or not isinstance(currency, dict)
        ):
            raise UserError(_(
                "The displayed report snapshot is malformed. Refresh the "
                "report and try again."
            ))
        column_indexes = [
            index for index, column in enumerate(columns[1:])
            if isinstance(column, dict)
            and column.get('expression_label') == expression_label
        ]
        matching_lines = [
            line for line in lines
            if isinstance(line, dict) and line.get('id') == line_id
        ]
        if len(column_indexes) != 1 or len(matching_lines) != 1:
            raise UserError(_(
                "The selected cell is not part of the displayed report "
                "snapshot. Refresh the report and try again."
            ))
        value_index = column_indexes[0]
        column = columns[value_index + 1]
        line_columns = matching_lines[0].get('columns')
        if not isinstance(line_columns, list) or value_index >= len(line_columns):
            raise UserError(_(
                "The selected cell is not part of the displayed report "
                "snapshot. Refresh the report and try again."
            ))
        cell = line_columns[value_index]
        value = cell.get('value') if isinstance(cell, dict) else None
        if (
            not isinstance(cell, dict)
            or cell.get('expression_label') != expression_label
            or not isinstance(value, (int, float))
            or isinstance(value, bool)
            or not math.isfinite(float(value))
            or not isinstance(displayed_amount, (int, float))
            or isinstance(displayed_amount, bool)
            or not math.isfinite(float(displayed_amount))
            or float(value) != float(displayed_amount)
            or not isinstance(column.get('scope'), dict)
            or not isinstance(currency.get('id'), int)
            or isinstance(currency.get('id'), bool)
            or currency['id'] < 1
        ):
            raise UserError(_(
                "The selected amount does not match the displayed report "
                "snapshot. Refresh the report and try again."
            ))
        return {
            'amount': float(value),
            'scope': column['scope'],
            'currency_id': currency['id'],
        }

    def get_analytic_column_drilldown_page(
        self, options, line_id, expression_label, offset=0, limit=80,
        execution_id=None, displayed_amount=None, page_token=None,
    ):
        self.ensure_one()
        self._eh_check_access('read')
        if (
            not isinstance(line_id, str)
            or not line_id
            or len(line_id) > _MAX_EXPAND_LINE_ID
            or not isinstance(expression_label, str)
            or not expression_label
            or len(expression_label) > _MAX_ANALYTIC_DRILLDOWN_EXPRESSION
        ):
            raise UserError(_("Invalid analytic drill-down cell."))
        try:
            safe_offset = int(offset)
            safe_limit = int(limit)
        except (TypeError, ValueError, OverflowError) as exc:
            raise UserError(_("Invalid analytic drill-down page.")) from exc
        if (
            safe_offset < 0
            or safe_offset > _MAX_EXPAND_OFFSET
            or safe_limit < 1
            or safe_limit > _MAX_EXPAND_PAGE_SIZE
        ):
            raise UserError(_("Invalid analytic drill-down page."))
        if (
            not isinstance(execution_id, int)
            or isinstance(execution_id, bool)
            or execution_id < 1
            or page_token not in (None, False, '')
            and (
                not isinstance(page_token, str)
                or len(page_token) > 128
            )
        ):
            raise UserError(_(
                "Invalid displayed report snapshot. Refresh the report and "
                "try again."
            ))

        effective_options, company_ids = self._eh_effective_options(
            options or {},
        )
        for key in tuple(effective_options):
            if key.startswith('_eh_analytic_column_'):
                effective_options.pop(key, None)
        context = dict(
            self.env.context,
            eh_report_code=self.code,
            allowed_company_ids=company_ids,
        )
        handler = self.env[self.handler_model].with_context(context)
        effective_options = handler.normalize_options(effective_options)
        if (
            self.code not in (
                'profit_and_loss', 'balance_sheet', 'trial_balance',
            )
            or getattr(handler, 'REPORT_CODE', None) != self.code
            or not getattr(
                handler, '_EH_ANALYTIC_COLUMN_DRILLDOWN', False,
            )
        ):
            raise UserError(_(
                "Weighted analytic drill-down is not available for this "
                "report."
            ))

        Execution = self.env['eh.account.report.execution']
        canonical_options = Execution._canonicalise_options(
            effective_options,
        )
        options_hash = Execution._hash_string(json.dumps(
            canonical_options, sort_keys=True, default=str,
        ))
        execution = Execution.search([('id', '=', execution_id)], limit=1)
        if not execution:
            raise AccessError(_(
                "The report execution is not accessible. Refresh the report "
                "and try again."
            ))
        execution._eh_check_access('read')
        if (
            execution.executed_by.id != self.env.uid
            or execution.state != 'done'
            or execution.result_format != 'json'
            or execution.report_code != self.code
        ):
            raise AccessError(_(
                "The report execution does not belong to this displayed "
                "report. Refresh the report and try again."
            ))
        try:
            stored_options = json.loads(execution.options_snapshot)
        except (TypeError, ValueError, json.JSONDecodeError) as exc:
            raise UserError(_(
                "The displayed report options snapshot is invalid. Refresh "
                "the report and try again."
            )) from exc
        if (
            not isinstance(stored_options, dict)
            or Execution._canonicalise_options(stored_options)
            != canonical_options
            or execution.options_hash != options_hash
        ):
            raise UserError(_(
                "The report options changed after this result was displayed. "
                "Refresh the report and try again."
            ))
        snapshot_payload = execution._eh_load_bound_json_snapshot(
            self.code, options_hash, company_ids,
        )
        snapshot_cell = self._eh_bound_analytic_snapshot_cell(
            snapshot_payload, line_id, expression_label, displayed_amount,
        )
        page = handler._eh_get_analytic_column_drilldown_page(
            effective_options,
            line_id,
            expression_label,
            offset=safe_offset,
            limit=safe_limit,
            page_token=page_token or None,
            snapshot_binding={
                'execution_id': execution.id,
                'options_hash': options_hash,
                'displayed_amount': snapshot_cell['amount'],
            },
        )
        if (
            not isinstance(page, dict)
            or not isinstance(page.get('total'), (int, float))
            or isinstance(page.get('total'), bool)
            or not math.isfinite(float(page['total']))
            or float(page['total']) != snapshot_cell['amount']
            or (page.get('currency') or {}).get('id')
            != snapshot_cell['currency_id']
            or Execution._canonicalise_options(page.get('scope'))
            != Execution._canonicalise_options(snapshot_cell['scope'])
        ):
            raise UserError(_(
                "The journal items no longer match the displayed amount. "
                "Refresh the report and try again."
            ))
        return page
