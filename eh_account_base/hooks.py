import logging

_logger = logging.getLogger(__name__)


def post_init_hook(env):
    _ensure_partner(env)
    user_group = env.ref(
        'eh_account_base.group_eh_user', raise_if_not_found=False,
    )
    manager_group = env.ref(
        'eh_account_base.group_eh_manager', raise_if_not_found=False,
    )
    auditor_group = env.ref(
        'eh_account_base.group_eh_auditor', raise_if_not_found=False,
    )
    if not user_group or not manager_group:
        _logger.warning(
            "eh_account_base post_init: privilege groups not found, "
            "skipping auto-promotion."
        )
        return

    upstream_user = env.ref(
        'account.group_account_user', raise_if_not_found=False,
    )
    upstream_manager = env.ref(
        'account.group_account_manager', raise_if_not_found=False,
    )

    Users = env['res.users'].sudo()

    if upstream_user:
        candidates = Users.search([
            ('groups_id', 'in', upstream_user.id),
        ])
        if candidates:
            user_group.sudo().write({'users': [(4, u.id) for u in candidates]})
            _logger.info(
                "eh_account_base post_init: promoted %d users to "
                "group_eh_user.", len(candidates),
            )

    if upstream_manager:
        candidates = Users.search([
            ('groups_id', 'in', upstream_manager.id),
        ])
        if candidates:
            manager_group.sudo().write({'users': [(4, u.id) for u in candidates]})
            _logger.info(
                "eh_account_base post_init: promoted %d users to "
                "group_eh_manager.", len(candidates),
            )

    admin = env.ref('base.user_admin', raise_if_not_found=False)
    if admin:
        user_group.sudo().write({'users': [(4, admin.id)]})
        manager_group.sudo().write({'users': [(4, admin.id)]})
        if auditor_group:
            auditor_group.sudo().write({'users': [(4, admin.id)]})
        _logger.info(
            "eh_account_base post_init: ensured admin is in EH groups."
        )


def _ensure_partner(env):
    Partner = env['res.partner'].sudo()
    if Partner.search([('email', '=', 'info@erpheritage.com.au')], limit=1):
        return
    country = env.ref('base.au', raise_if_not_found=False)
    state = env['res.country.state'].search(
        [('code', '=', 'VIC'), ('country_id', '=', country.id)], limit=1,
    ) if country else env['res.country.state'].browse()
    vals = {
        'name': 'ERP Heritage - Your Odoo Partner',
        'is_company': True,
        'website': 'https://www.erpheritage.com.au',
        'email': 'info@erpheritage.com.au',
        'phone': '+61 469 095 910',
        'mobile': '+61 469 095 910',
        'street': 'Brotus Wy',
        'city': 'Donnybrook',
        'zip': '3064',
        'country_id': country.id if country else False,
        'state_id': state.id if state else False,
    }
    Partner.create({k: v for k, v in vals.items() if k in Partner._fields})
