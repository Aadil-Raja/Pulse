{
    'name': 'Recycle Bin | Restore Deleted Records',
    "version": '18.0.1.0.6',
    'category': 'Productivity',
    'summary': 'The Recycle Bin app for Odoo allows you to safely recover accidentally deleted records. It features customizable retention periods, role-based access control, and audit logs for enhanced data security and management.',
    'description': """
        Recycle Bin by Zehntech Technologies provides a system-wide safety net for accidental
        record deletion in Odoo. Instead of permanently removing data, deleted records are
        captured and stored for recovery, with configurable retention periods, role-based access
        control, and a full audit trail for accountability.

        Key Features
        ------------
        - Universal Delete Capture: Automatically intercepts deletions across almost every Odoo model and stores a recoverable snapshot instead of a hard delete.
        - One-Click Restoration: Rebuilds and re-creates deleted records, including cascading parent/child relationships.
        - Configurable Retention Policy: Automatically purges recycle bin entries after a configurable number of days via a daily scheduled action.
        - Role-Based Access Control: Three graduated permission groups (Admin, Manager, User) govern who can view, restore, or permanently delete records.
        - Audit Log: Tracks every create, restore, and delete action with user and timestamp for full accountability.
        - Exclude Models: Administrators can exclude specific models from recycle bin capture via Settings.

        Tags: Recycle Bin, Data Recovery, Undo Delete, Audit Log, Data Retention, Odoo Apps
    """,
    "author": "Zehntech Technologies Inc.",
    "company": "Zehntech Technologies Inc.",
    "maintainer": "Zehntech Technologies Inc.",
    "contributor": "Zehntech Technologies Inc.",
    "website": "https://www.zehntech.com/",
    "support": "odoo-support@zehntech.com",
    "depends": [  'sale_management', 'contacts','base','web'],
    'data': [
        'security/group_rule.xml',
        'security/ir.model.access.csv',
        'views/recycle_bin_view.xml',
        'data/scheduledaction.xml',
        'views/recycle_bin_menu.xml',
        'views/setting_view.xml',
        'views/audit_log_view.xml',
        'views/audit_log_menu.xml',
    ],

    'assets': {
    'web.assets_backend': [
        'zehntech_recycle_bin/static/src/js/recycle_bin_notification.js',
        'zehntech_recycle_bin/static/src/js/custom_notification.js',
        ],
    },
    "images": [],

    'license': 'OPL-1',
    'installable': True,
    'application': True,
    'auto_install': False,
    'price': 0.00,
    'currency': 'USD'
}
