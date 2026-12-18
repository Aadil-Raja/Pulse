"""Import one authenticated retail sale inside the receiver's transaction."""
from odoo import Command


class SessionUnavailable(Exception):
    pass


class InvalidSale(Exception):
    pass


def post_sale(env, device, sale):
    config = env['pos.config'].browse(device['config']).exists()
    if not config or config.company_id.id != device['company'] or not config.active:
        raise SessionUnavailable()
    config = config.with_company(config.company_id)
    env = config.env
    session = config.current_session_id
    if not session:
        raise SessionUnavailable()
    # Serialize with session close and bind one local shift to one central shift.
    env.cr.execute("SELECT state FROM pos_session WHERE id = %s FOR UPDATE", [session.id])
    if env.cr.fetchone() != ('opened',):
        raise SessionUnavailable()
    if session.sync_source_shift and session.sync_source_shift != sale['shift']:
        raise SessionUnavailable()
    if not session.sync_source_shift:
        if env['pos.session'].search_count([('sync_source_shift', '=', sale['shift'])]):
            raise InvalidSale('Original central shift is closed')
        session.sync_source_shift = sale['shift']

    currency = config.currency_id
    if currency.name != sale['currency'] or config.default_fiscal_position_id:
        raise InvalidSale('Currency or fiscal position mismatch')
    if env['pos.order'].search_count([('uuid', '=', sale['order'])]):
        raise InvalidSale('Order UUID already exists outside this receipt')

    lines = []
    total = tax = 0.0
    for line in sale['lines']:
        if line['key'] not in device['skus']:
            raise InvalidSale('Product outside authorized catalogue')
        product = env['product.product'].search([
            ('company_id', 'in', [False, config.company_id.id]),
            ('available_in_pos', '=', True), ('sale_ok', '=', True),
            ('default_code', '=', line['key']),
        ], limit=2)
        if len(product) != 1 or product.tracking != 'none' or product.type == 'combo':
            raise InvalidSale('Missing, ambiguous or unsupported product')
        if line['unit'] < 0 or not 0 <= line['discount'] <= 100:
            raise InvalidSale('Invalid price or discount')
        taxes = product.taxes_id.filtered(lambda t: t.company_id == config.company_id)
        amounts = taxes.compute_all(line['unit'] * (1 - line['discount'] / 100),
                                    currency, line['qty'], product=product)
        gross, net = amounts['total_included'], amounts['total_excluded']
        if currency.compare_amounts(gross, line['amount']):
            raise InvalidSale('Line totals or taxes differ')
        total += gross
        tax += gross - net
        lines.append(Command.create(dict(
            product_id=product.id, full_product_name=product.display_name,
            qty=line['qty'], price_unit=line['unit'], discount=line['discount'],
            tax_ids=[Command.set(taxes.ids)], price_subtotal=net,
            price_subtotal_incl=gross,
        )))

    payments = []
    for payment in sale['payments']:
        name = device.get('payments', {}).get(payment['key'], payment['key'])
        method = session.payment_method_ids.filtered(lambda m: m.name == name)
        if (len(method) != 1 or method.type not in ('cash', 'bank') or
                method.split_transactions or method.use_payment_terminal or
                (payment['amount'] < 0 and not method.is_cash_count)):
            raise InvalidSale('Missing, ambiguous or unsupported payment method')
        payments.append(Command.create(dict(
            payment_method_id=method.id, amount=payment['amount'],
            payment_date=sale['sold_utc'], is_change=payment['amount'] < 0,
        )))
    paid = sum(p['amount'] for p in sale['payments'])
    if currency.compare_amounts(total, sale['total']) or currency.compare_amounts(total, paid):
        raise InvalidSale('Totals differ')
    orders = env['pos.order']
    order_id = orders._process_order(dict(
        name=f"{device['code']}/{sale['order']}", uuid=sale['order'],
        date_order=sale['sold_utc'], session_id=session.id, user_id=env.uid,
        company_id=config.company_id.id, pricelist_id=config.pricelist_id.id,
        lines=lines, payment_ids=payments, state='paid', to_invoice=False,
        amount_tax=currency.round(tax), amount_total=currency.round(total),
        amount_paid=paid, amount_return=0,
    ), False)
    order = orders.browse(order_id)
    if (order.state != 'paid' or order.session_id != session or
            currency.compare_amounts(order.amount_total, total) or
            currency.compare_amounts(order.amount_paid, total)):
        raise InvalidSale('Odoo could not finalize this sale')
    return order
