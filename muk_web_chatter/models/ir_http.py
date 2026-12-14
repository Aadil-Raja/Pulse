from odoo import models


class IrHttp(models.AbstractModel):

    _inherit = "ir.http"

    
    def session_info(self):
        result = super(IrHttp, self).session_info()
        result['chatter_position'] = self.env.user.chatter_position
        return result
