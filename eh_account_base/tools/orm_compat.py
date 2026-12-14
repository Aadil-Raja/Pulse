from odoo.release import version_info

_NEW_READ_GROUP = version_info[0] >= 17


def grouped_sum(model, domain, groupby_field, sum_field):
    if _NEW_READ_GROUP:
        rows = model._read_group(
            domain, [groupby_field], ['%s:sum' % sum_field],
        )
        out = []
        for group_value, total in rows:
            gid = group_value.id if hasattr(group_value, 'id') else group_value
            out.append((gid, total or 0.0))
        return out
    rows = model.read_group(
        domain, ['%s:sum' % sum_field], [groupby_field],
    )
    out = []
    for row in rows:
        raw = row.get(groupby_field)
        gid = raw[0] if isinstance(raw, (list, tuple)) else raw
        out.append((gid, row.get(sum_field) or 0.0))
    return out


def read_group_compat(model, domain, groupby, aggregates):
    if _NEW_READ_GROUP:
        return model._read_group(domain, groupby, aggregates)
    field_specs = list(dict.fromkeys(
        spec.split(':', 1)[0] for spec in groupby
    ))
    agg_plan = []
    for agg in aggregates:
        if agg == '__count':
            agg_plan.append(('__count', None))
            continue
        fname, _sep, func = agg.partition(':')
        func = func or 'sum'
        alias = '%s_%s' % (fname, func)
        field_specs.append('%s:%s(%s)' % (alias, func, fname))
        agg_plan.append((alias, func))
    if not field_specs:
        field_specs.append('__count')
    rows = model.read_group(domain, field_specs, groupby, lazy=False)
    out = []
    for row in rows:
        values = []
        for spec in groupby:
            fname = spec.split(':')[0].split('.')[0]
            raw = row.get(spec, row.get(fname))
            field = model._fields.get(fname)
            if field is not None and field.type == 'many2one':
                rid = raw[0] if isinstance(raw, (list, tuple)) else raw
                comodel = model.env[field.comodel_name]
                values.append(comodel.browse(rid) if rid else comodel)
            else:
                values.append(raw)
        for key, func in agg_plan:
            if key == '__count':
                values.append(row.get('__count', 0))
                continue
            val = row.get(key)
            if val is None and func == 'sum':
                val = 0.0
            values.append(val)
        out.append(tuple(values))
    return out
