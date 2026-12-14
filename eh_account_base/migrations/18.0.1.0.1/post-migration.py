import logging

_logger = logging.getLogger(__name__)


def migrate(cr, version):
    if not version:
        return

    cr.execute(
        """
        SELECT id FROM ir_model_data
        WHERE module = 'eh_account_base'
          AND name IN ('group_eh_user', 'group_eh_manager')
        """,
    )
    if cr.rowcount < 2:
        _logger.warning(
            "eh_account_base 19.0.1.0.1 migration: new groups not yet "
            "loaded, skipping promotion. Re-run upgrade.",
        )
        return

    cr.execute(
        """
        WITH src AS (
            SELECT res_id AS gid
            FROM ir_model_data
            WHERE module = 'account'
              AND name = 'group_account_user'
        ), dst AS (
            SELECT res_id AS gid
            FROM ir_model_data
            WHERE module = 'eh_account_base'
              AND name = 'group_eh_user'
        )
        INSERT INTO res_groups_users_rel (gid, uid)
        SELECT dst.gid, rel.uid
        FROM res_groups_users_rel rel, src, dst
        WHERE rel.gid = src.gid
        ON CONFLICT DO NOTHING
        """,
    )
    user_promoted = cr.rowcount

    cr.execute(
        """
        WITH src AS (
            SELECT res_id AS gid
            FROM ir_model_data
            WHERE module = 'account'
              AND name = 'group_account_manager'
        ), dst AS (
            SELECT res_id AS gid
            FROM ir_model_data
            WHERE module = 'eh_account_base'
              AND name = 'group_eh_manager'
        )
        INSERT INTO res_groups_users_rel (gid, uid)
        SELECT dst.gid, rel.uid
        FROM res_groups_users_rel rel, src, dst
        WHERE rel.gid = src.gid
        ON CONFLICT DO NOTHING
        """,
    )
    manager_promoted = cr.rowcount

    _logger.info(
        "eh_account_base 19.0.1.0.1: promoted %d users to "
        "group_eh_user and %d users to group_eh_manager.",
        user_promoted, manager_promoted,
    )
