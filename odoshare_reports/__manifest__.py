{
    'name': 'Reports Engine: Filters, Drill-Down, PDF (Portrait / Landscape) and Excel Export',
    'summary': 'The base of the OdoShare reports: one Reports page with period filters, grouping, comparison, expandable rows, totals and export to PDF (portrait or landscape) and Excel. Install the report modules you need on top of it',
    'description': """
OdoShare Reports (base)
=======================
The engine of the OdoShare report modules. On its own it adds no menu: install one or more of

* odoshare_reports_accounting: trial balance, general ledger, partner ledger, statements, aged balances;
* odoshare_reports_financial: P&L, balance sheet, cash flow, ratios, analytic reports;
* odoshare_reports_vat: VAT by quarter and the ZATCA VAT return;
* odoshare_reports_invoices: sales and purchase invoice reports;
* odoshare_reports_sales, odoshare_reports_purchase;
* odoshare_reports_stock, odoshare_reports_stock_advanced.

Each report: period filter, partner / product filter, grouping, comparison with the previous period,
expandable rows, totals, Excel export and PDF export in portrait or landscape (Odoo's company header and footer).
""",
    'version': '18.0.1.3.1',
    'category': 'Accounting/Accounting',
    'author': 'OdoShare',
    'maintainer': 'OdoShare',
    'website': 'https://odoshare.com',
    'support': 'info@odoshare.com',
    'license': 'OPL-1',
    'images': [],
    'depends': ['account'],
    'data': [
        'data/export_model.xml',
        'report/export_report.xml',
        'views/reports_views.xml',
    ],
    'assets': {
        'web.assets_backend': [
            'odoshare_reports/static/src/compat.js',
            'odoshare_reports/static/src/report_defs.js',
            'odoshare_reports/static/src/report_view.js',
            'odoshare_reports/static/src/reports.js',
            'odoshare_reports/static/src/reports.xml',
            'odoshare_reports/static/src/reports.scss',
        ],
    },
    'installable': True,
    'application': False,
}
