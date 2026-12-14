from . import models


def post_init_hook(env):
    env['eh.noncash.transaction'].action_eh_ias7_auto_tag()
