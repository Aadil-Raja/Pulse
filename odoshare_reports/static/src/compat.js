const SERIES = 18;

const isLeaf = (x) => Array.isArray(x) && x.length === 3 && typeof x[0] === "string";

function mapStorable(domain) {
    if (SERIES >= 18) {
        return domain;
    }
    return domain.map((x) => (isLeaf(x) && x[0] === "is_storable" ? ["type", "=", x[2] ? "product" : "consu"] : x));
}

function moveToLayer(domain) {
    return domain.map((x) => {
        if (!isLeaf(x)) {
            return x;
        }
        if (x[0] === "is_in") {
            return ["quantity", x[2] ? ">" : "<=", 0];
        }
        if (x[0] === "is_out") {
            return ["quantity", x[2] ? "<" : ">=", 0];
        }
        if (x[0] === "product_id" || x[0] === "company_id") {
            return x;
        }
        return ["stock_move_id." + x[0], x[1], x[2]];
    });
}

const usesValue = (fields) => fields.some((f) => f === "value" || f.startsWith("value:"));
const hasInOut = (domain) => domain.some((x) => isLeaf(x) && (x[0] === "is_in" || x[0] === "is_out"));

export function compatOrm(orm) {
    const c = Object.create(orm);

    c.searchRead = async (model, domain, fields, kwargs = {}) => {
        domain = mapStorable(domain || []);
        if (model === "product.product" && fields && fields.includes("total_value")) {
            const recs = await orm.searchRead(model, domain, fields.map((f) => (f === "total_value" ? "value_svl" : f)), kwargs);
            recs.forEach((r) => (r.total_value = r.value_svl || 0));
            return recs;
        }
        if (model === "stock.move" && fields && (fields.includes("value") || hasInOut(domain))) {
            const moves = await orm.searchRead(model, domain.filter((x) => !(isLeaf(x) && (x[0] === "is_in" || x[0] === "is_out"))),
                fields.filter((f) => f !== "value"), kwargs);
            if (moves.length) {
                const layers = await orm.searchRead("stock.valuation.layer", [["stock_move_id", "in", moves.map((m) => m.id)]], ["stock_move_id", "value"]);
                const val = {};
                layers.forEach((l) => (val[l.stock_move_id[0]] = (val[l.stock_move_id[0]] || 0) + (l.value || 0)));
                moves.forEach((m) => (m.value = val[m.id] || 0));
            }
            return moves;
        }
        return orm.searchRead(model, domain, fields, kwargs);
    };

    c.read = async (model, ids, fields, kwargs = {}) => {
        if (model === "res.company" && fields && fields.includes("account_stock_valuation_id")) {
            const rest = fields.filter((f) => f !== "account_stock_valuation_id");
            const recs = rest.length ? await orm.read(model, ids, rest, kwargs) : ids.map((id) => ({ id }));
            recs.forEach((r) => (r.account_stock_valuation_id = false));
            return recs;
        }
        if (model === "product.product" && fields && fields.includes("total_value")) {
            const recs = await orm.read(model, ids, fields.map((f) => (f === "total_value" ? "value_svl" : f)), kwargs);
            recs.forEach((r) => (r.total_value = r.value_svl || 0));
            return recs;
        }
        return orm.read(model, ids, fields, kwargs);
    };

    c.searchCount = (model, domain, kwargs) => orm.searchCount(model, mapStorable(domain || []), kwargs);

    c.readGroup = async (model, domain, fields, groupby, kwargs = {}) => {
        domain = mapStorable(domain || []);
        if (model !== "stock.move" || !(usesValue(fields) || hasInOut(domain))) {
            return orm.readGroup(model, domain, fields, groupby, kwargs);
        }
        const layers = await orm.searchRead("stock.valuation.layer", moveToLayer(domain), ["stock_move_id", "product_id", "quantity", "value"], { limit: 100000 });
        const moveFields = groupby.filter((g) => g !== "product_id");
        const moveIds = [...new Set(layers.filter((l) => l.stock_move_id).map((l) => l.stock_move_id[0]))];
        const moves = {};
        if (moveFields.length && moveIds.length) {
            (await orm.read("stock.move", moveIds, moveFields)).forEach((m) => (moves[m.id] = m));
        }
        const groups = new Map();
        for (const l of layers) {
            const m = (l.stock_move_id && moves[l.stock_move_id[0]]) || {};
            const keyVals = groupby.map((g) => (g === "product_id" ? l.product_id : m[g] || false));
            const key = JSON.stringify(keyVals.map((v) => (Array.isArray(v) ? v[0] : v)));
            if (!groups.has(key)) {
                const row = { __count: 0, __domain: [] };
                groupby.forEach((g, i) => (row[g] = keyVals[i]));
                for (const f of fields) {
                    row[f.split(":")[0]] = 0;
                }
                groups.set(key, row);
            }
            const row = groups.get(key);
            row.__count += 1;
            for (const f of fields) {
                const name = f.split(":")[0];
                if (name === "value") {
                    row.value += l.value || 0;
                } else if (name === "quantity") {
                    row.quantity += Math.abs(l.quantity || 0);
                }
            }
        }
        return [...groups.values()];
    };

    return c;
}
