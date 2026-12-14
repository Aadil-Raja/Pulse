from odoo import models
from odoo.tools.translate import LazyTranslate

_lt = LazyTranslate(__name__)


class EhAgedPayableHandler(models.AbstractModel):
    _name = 'eh.account.dynamic.report.handler.aged_payable'
    _inherit = 'eh.account.dynamic.report.handler.aged_base'
    _description = "Aged Payable report handler"

    REPORT_CODE = 'aged_payable'
    REPORT_NAME = _lt("Aged Payable")

    ACCOUNT_TYPES = ('liability_payable',)
    SIGN = -1
