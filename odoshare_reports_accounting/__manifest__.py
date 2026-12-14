{
    'name': 'Accounting Reports: Trial Balance, General Ledger, Partner Statements, Aged Balances (PDF & Excel)',
    'summary': 'Trial balance, general ledger, partner ledger, journal audit, unposted entries, cash and bank book, customer and vendor statements and balances, aged receivables and payables, receipts and payments; PDF (portrait / landscape) and Excel',
    'version': '18.0.1.0.5',
    'category': 'Accounting/Accounting',
    'author': 'OdoShare',
    'maintainer': 'OdoShare',
    'website': 'https://odoshare.com',
    'support': 'info@odoshare.com',
    'license': 'OPL-1',
    'images': [],
    'depends': ['odoshare_reports'],
    'data': [
        'views/menus.xml',
    ],
    'assets': {
        'web.assets_backend': [
            'odoshare_reports_accounting/static/src/sections.js',
        ],
    },
    'installable': True,
    'application': False,
}
