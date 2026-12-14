from odoo import _, api, fields, models
from odoo.exceptions import UserError


class EhAccountReportFoldState(models.Model):
    _name = 'eh.account.report.fold.state'
    _description = "Per-user fold state for dynamic reports"
    _order = 'user_id, report_code, line_id'

    user_id = fields.Many2one(
        'res.users', required=True, ondelete='cascade', index=True,
        default=lambda self: self.env.user,
    )
    report_code = fields.Char(
        required=True, index=True,
        help=(
            "Report code that emitted the line, e.g. 'balance_sheet' "
            "or 'profit_and_loss'. Matches the code on "
            "eh.account.dynamic.report."
        ),
    )
    line_id = fields.Char(
        required=True, index=True,
        help=(
            "Unique identifier the handler emitted for the line, e.g. "
            "'section-assets-group-12_47'. Stable across reloads "
            "because it derives from chart-of-accounts ids."
        ),
    )
    is_unfolded = fields.Boolean(
        default=True,
        help=(
            "True when the user has the line expanded; false when "
            "collapsed. Default True so a freshly-encountered line "
            "starts expanded (matching the OWL viewer's first-render "
            "behaviour)."
        ),
    )

    _sql_constraints = [
        ('unique_state', 'unique(user_id, report_code, line_id)', 'Only one fold state per (user, report, line).'),
    ]

    @api.model
    def get_for_user(self, report_code):
        rows = self.search_read(
            [
                ('user_id', '=', self.env.user.id),
                ('report_code', '=', report_code),
            ],
            ['line_id', 'is_unfolded'],
        )
        return {r['line_id']: r['is_unfolded'] for r in rows}

    @api.model
    def set_for_user(self, report_code, line_id, is_unfolded):
        existing = self.search([
            ('user_id', '=', self.env.user.id),
            ('report_code', '=', report_code),
            ('line_id', '=', line_id),
        ], limit=1)
        if existing:
            if existing.is_unfolded != bool(is_unfolded):
                existing.is_unfolded = bool(is_unfolded)
            return existing
        return self.create({
            'user_id': self.env.user.id,
            'report_code': report_code,
            'line_id': line_id,
            'is_unfolded': bool(is_unfolded),
        })

    _EH_MAX_BULK_STATES = 10000

    @api.model
    def set_many_for_user(self, report_code, states):
        self.check_access_rights('create')
        self.check_access_rights('write')
        if not isinstance(states, dict):
            raise UserError(_("Fold states must map line ids to a flag."))
        if len(states) > self._EH_MAX_BULK_STATES:
            raise UserError(_("Too many fold states in one request."))
        wanted = {
            str(line_id): bool(is_unfolded)
            for line_id, is_unfolded in states.items()
        }
        existing = self.search([
            ('user_id', '=', self.env.user.id),
            ('report_code', '=', report_code),
            ('line_id', 'in', list(wanted)),
        ])
        for record in existing:
            if record.is_unfolded != wanted[record.line_id]:
                record.is_unfolded = wanted[record.line_id]
        known = set(existing.mapped('line_id'))
        to_create = [{
            'user_id': self.env.user.id,
            'report_code': report_code,
            'line_id': line_id,
            'is_unfolded': is_unfolded,
        } for line_id, is_unfolded in wanted.items() if line_id not in known]
        if to_create:
            self.create(to_create)
        return True

    @api.model
    def reset_for_user(self, report_code):
        self.check_access_rights('unlink')
        self.search([
            ('user_id', '=', self.env.user.id),
            ('report_code', '=', report_code),
        ]).unlink()
