{
    'name': 'Odoo Product Stock Audit',
    'version': '18.0.1.2.8',
    'summary': 'Audit one product over a period: opening stock, purchased, '
               'vendor returns, sold, customer returns, transfers, '
               'adjustments, scrap, manufacturing and closing stock.',
    'description': """
Product Stock Audit
===================
Pick a product, a period and (optionally) warehouses, locations or a lot.
The audit explains how the opening stock became the closing stock.

* Opening stock at the start of the period
* Purchased (received from vendors) and returned to vendors
* Sold (delivered to customers) and customer returns
* Transfers in and out of the audited locations, internal moves inside them
* Inventory adjustments (+ / -) and scrap
* Manufactured and consumed in manufacturing
* Closing stock, checked against Odoo's own on-hand quantity

Every line opens the stock moves behind it. Print the audit as a PDF.
    """,
    'category': 'Inventory/Inventory',
    'author': 'Novator Technologies',
    'live_test_url': 'https://youtu.be/Y7HJvJ8c8y4',
    'website': 'https://novatorapps.com',
    'support': 'support@novator.co',
    'license': 'LGPL-3',
    'depends': ['stock'],
    'data': [
        'security/ir.model.access.csv',
        'wizard/stock_audit_views.xml',
        'report/stock_audit_report.xml',
    ],
    'images': [],
    'installable': True,
    'application': False,
}
