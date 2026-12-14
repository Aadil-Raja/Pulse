from odoo import models
from odoo.tools.translate import LazyTranslate

_lt = LazyTranslate(__name__)


class EhAgedReceivableHandler(models.AbstractModel):
    _name = 'eh.account.dynamic.report.handler.aged_receivable'
    _inherit = 'eh.account.dynamic.report.handler.aged_base'
    _description = "Aged Receivable report handler"

    REPORT_CODE = 'aged_receivable'
    REPORT_NAME = _lt("Aged Receivable")

    ACCOUNT_TYPES = ('asset_receivable',)
    SIGN = 1
