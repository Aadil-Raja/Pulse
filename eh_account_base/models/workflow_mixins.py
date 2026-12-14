from odoo import _, api, fields, models
from odoo.exceptions import AccessError, UserError
from odoo.tools import SQL


class EhWorkflowGuard(models.AbstractModel):
    _name = 'eh.workflow.guard'
    _description = "Workflow state-write guard"

    _eh_guarded_fields = ('state',)
    _eh_create_guarded_fields = None

    @api.model
    def default_get(self, fields_list):
        defaults = super().default_get(fields_list)
        if self.env.su:
            return defaults
        guarded = set(
            self._eh_create_guarded_fields
            if self._eh_create_guarded_fields is not None
            else self._eh_guarded_fields
        ).intersection(fields_list)
        for field_name in guarded:
            field = self._fields.get(field_name)
            if field and field.default:
                defaults[field_name] = field.default(self)
            else:
                defaults.pop(field_name, None)
        return defaults

    @api.model_create_multi
    def create(self, vals_list):
        if not self.env.su:
            guarded = set(self._eh_create_guarded_fields
                          if self._eh_create_guarded_fields is not None
                          else self._eh_guarded_fields)
            vals_list = [
                {k: v for k, v in (vals or {}).items() if k not in guarded}
                for vals in vals_list
            ]
            guarded_defaults = {'default_%s' % name for name in guarded}
            create_context = {
                key: value for key, value in self.env.context.items()
                if key not in guarded_defaults
            }
            create_self = self.with_context(create_context)
            return super(EhWorkflowGuard, create_self).create(vals_list)
        return super().create(vals_list)

    def write(self, vals):
        if not self.env.su:
            blocked = set(vals) & set(self._eh_guarded_fields)
            if blocked:
                raise AccessError(_(
                    "%(model)s: fields %(fields)s can only change through "
                    "the record's own actions, not a direct write. Use the "
                    "provided buttons/methods.",
                    model=self._description,
                    fields=', '.join(sorted(blocked)),
                ))
        return super().write(vals)

    def _eh_workflow_write(self, vals):
        if not self.env.su:
            self._eh_check_access('write')
        return self.sudo().write(vals)

    def _eh_workflow_action(self):
        if not self.env.su:
            self._eh_check_access('write')
        return self.sudo()


class EhPostOnce(models.AbstractModel):
    _name = 'eh.post.once'
    _description = "Post-once idempotency helper"

    @api.model
    def _eh_lock_post_once_sources(self, source_field, source_ids):
        lock_names = tuple(
            "%s:post-once:%s:%d" % (self._name, source_field, source_id)
            for source_id in sorted({int(i) for i in source_ids})
        )
        for lock_name in lock_names:
            self.env.cr.execute(
                "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
                [lock_name],
            )
        return lock_names

    def _eh_assert_source_unposted(self, source_field, posted_states=('posted',),
                                   state_field='state'):
        self.ensure_one()
        source = self[source_field]
        source_ids = source.ids if hasattr(source, 'ids') else [source.id]
        if not source_ids:
            return
        self._eh_lock_post_once_sources(source_field, source_ids)
        source = source.sudo()
        source.flush_recordset()
        self.env.cr.execute(
            SQL(
                "SELECT id FROM %s WHERE id IN %s ORDER BY id FOR UPDATE",
                SQL.identifier(source._table),
                tuple(sorted({int(i) for i in source_ids})),
            )
        )
        dup = self.sudo().with_context(active_test=False).search([
            (state_field, 'in', list(posted_states)),
            ('id', '!=', self.id),
            (source_field, 'in', source_ids),
        ], limit=5)
        if dup:
            raise UserError(_(
                "The source records were already booked by another posting. "
                "A period/source can only be posted once; reverse the "
                "existing posting first."
            ))


class EhGlReversal(models.AbstractModel):
    _name = 'eh.gl.reversal'
    _description = "GL reversal + re-seal helper"

    def _eh_seal_reversal(self, reversal_moves):
        if not reversal_moves:
            return reversal_moves
        for reversal in reversal_moves:
            if not reversal.reversed_entry_id:
                raise UserError(_(
                    "A sealed reversal must retain its exact original-entry "
                    "link."
                ))
            reversal._eh_validate_verified_reversal(
                reversal.reversed_entry_id,
            )
        sealable = reversal_moves.filtered(
            lambda m: 'eh_sealed' in m._fields and not m.eh_sealed)
        if sealable:
            sealable._eh_stamp_verified_seal()
        return reversal_moves

    def _eh_reverse_sealed_move(self, move, date=None, ref=None, cancel=True):
        if not move:
            return move.browse()
        reversal = move._eh_reverse_with_verified_capability([{
            'date': date or fields.Date.context_today(self),
            'ref': ref or _("Reversal of %s", move.name or move.display_name),
        }], cancel=cancel)
        return self._eh_seal_reversal(reversal)
