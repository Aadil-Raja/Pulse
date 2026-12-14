import threading
from contextvars import ContextVar

from odoo import models
from odoo.http import request
from odoo.service import model as service_model

RPC_ADDRESS = ContextVar('om_user_audit_rpc_address', default=None)
RPC_CALL = threading.local()


def marking_rpc_calls(execute_cr):
    if getattr(execute_cr, 'om_marking', False):
        return execute_cr

    def execute(cr, uid, obj, method, *args, **kw):
        RPC_CALL.model_method = f'{obj}.{method}'
        try:
            return execute_cr(cr, uid, obj, method, *args, **kw)
        finally:
            RPC_CALL.model_method = ''
    execute.om_marking = True
    return execute


service_model.execute_cr = marking_rpc_calls(service_model.execute_cr)


def mark_rpc_entry(model_name, method):
    if request:
        request.om_rpc_entry = (model_name, method)


def client_address():
    if request:
        return request.httprequest.remote_addr
    return RPC_ADDRESS.get()


class Base(models.AbstractModel):
    _inherit = 'base'

    def _om_rpc_entry(self, method):
        if self.env.su:
            return False
        if request:
            entry = getattr(request, 'om_rpc_entry', None)
            return bool(entry) and entry[0] == self._name and entry[1] in (method, '*')
        marker = getattr(RPC_CALL, 'model_method', None)
        return marker == f'{self._name}.{method}'
