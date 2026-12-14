import logging

from odoo import _, api, fields, models
from odoo.exceptions import UserError


_logger = logging.getLogger(__name__)


class EhAuditMixin(models.AbstractModel):
    _name = 'eh.audit.mixin'
    _description = "Append-only audit row"
    _order = 'create_date desc, id desc'

    _eh_audit_writable_fields = ('comment',)
    _eh_audit_unlink_message = (
        "Audit log rows cannot be deleted; they are an immutable trail. "
        "Reverse or void the underlying action instead."
    )

    user_id = fields.Many2one(
        'res.users', required=True, index=True,
        default=lambda self: self.env.user,
        string="Actor",
        help="User who performed the action this row records.",
    )
    comment = fields.Text(
        help=(
            "Free-form note. The only field that stays writable after "
            "the row is created."
        ),
    )
    create_date = fields.Datetime(readonly=True)

    def write(self, vals):
        forbidden = set(vals) - set(self._eh_audit_writable_fields)
        if forbidden:
            raise UserError(_(
                "%(model)s rows are append-only. Fields blocked: "
                "%(fields)s",
                model=self._description,
                fields=', '.join(sorted(forbidden)),
            ))
        return super().write(vals)

    @api.ondelete(at_uninstall=False)
    def _eh_audit_block_unlink(self):
        raise UserError(self._eh_audit_unlink_message)


class EhCronBatchMixin(models.AbstractModel):
    _name = 'eh.cron.batch.mixin'
    _description = "Per-record savepoint batch helper"

    def _eh_for_each_savepoint(self, records, func, on_error=None,
                               log_label=None):
        label = log_label or self._description or self._name
        failures = []
        for record in records:
            try:
                with self.env.cr.savepoint():
                    func(record)
            except Exception as exc:
                _logger.warning(
                    "%s: batch step failed for %s: %s",
                    label, record.display_name, exc,
                )
                failures.append((record.id, exc))
                if on_error is not None:
                    try:
                        with self.env.cr.savepoint():
                            on_error(record, exc)
                    except Exception as exc2:
                        _logger.error(
                            "%s: error handler also failed for %s: %s",
                            label, record.display_name, exc2,
                        )
        return failures
