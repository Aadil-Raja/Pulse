"""Transport-independent validation for a restricted pilot."""
import json
from uuid import UUID
from decimal import Decimal


def encode(obj):
    return json.dumps(obj, allow_nan=False, sort_keys=True, separators=(',', ':'))


def validate(obj):
    if not isinstance(obj, dict) or set(obj) != {'v','event','order','shift','sold_utc','currency','lines','payments','total','rounding'}:
        raise ValueError('Unexpected shape')
    if obj['v'] not in (1, 2) or obj['currency'] != 'PKR':
        raise ValueError('Only version 1 or 2 PKR supported')
    for field in ('event','order','shift'):
        if str(UUID(str(obj[field]))) != obj[field]:
            raise ValueError('Invalid UUID')
    from datetime import datetime
    datetime.strptime(str(obj['sold_utc']), '%Y-%m-%d %H:%M:%S')
    def number(v):
        if type(v) not in (float, int) or abs(v) > 10**10:
            raise ValueError('Invalid amount')
        d = Decimal(str(v))
        if not d.is_finite():
            raise ValueError('Nonfinite amount')
        return d
    def total(key, fields):
        rows = obj[key]
        if not isinstance(rows,list) or not 1 <= len(rows) <= 500:
            raise ValueError('Invalid items')
        result = Decimal(0)
        for row in rows:
            extra = ({'barcode'} if key == 'lines' else {'kind'}) if obj['v'] == 2 else set()
            if not isinstance(row, dict) or set(row) != set(fields) | extra:
                raise ValueError('Unexpected line')
            identifiers = [row['key'], row.get('barcode', '')]
            if any(not isinstance(v, str) or len(v) > 128 for v in identifiers) or not any(v.strip() for v in identifiers):
                raise ValueError('Missing key')
            if 'kind' in row and row['kind'] not in ('cash', 'bank'):
                raise ValueError('Unsupported payment type')
            for name in fields[1:]:
                number(row[name])
            result += number(row['amount'])
        return result
    due = number(obj['total'])
    lines = total('lines',['key','qty','unit','discount','amount'])
    paid = total('payments',['key','amount'])
    if number(obj['rounding']) != 0 or due <= 0 or abs(due-lines)>Decimal('0.01') or abs(due-paid)>Decimal('0.01'):
        raise ValueError('Totals need review')
    if any(x['qty'] <= 0 for x in obj['lines']):
        raise ValueError('Refund requires review')
    return encode(obj)


def receipt(existing, payload):
    if existing is None:
        return 'staged'
    return 'duplicate' if existing == payload else 'conflict'
