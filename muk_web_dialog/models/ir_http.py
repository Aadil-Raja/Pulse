from odoo import models


class IrHttp(models.AbstractModel):

    _inherit = "ir.http"

    
    def session_info(self):
        result = super(IrHttp, self).session_info()
        result['dialog_size'] = self.env.user.dialog_size
        return result
