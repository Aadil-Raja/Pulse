/** @odoo-module **/

export const ROW_HEIGHT = 28;
export const OVERSCAN = 8;
export const DEFAULT_VIEWPORT_PX = 900;

export function computeFilterKeepSet(lines, rawQuery) {
    const q = (rawQuery || "").trim().toLowerCase();
    if (!q || !lines || !lines.length) {
        return null;
    }
    const byId = new Map();
    for (const line of lines) {
        byId.set(line.id, line);
    }
    const directMatch = new Set();
    for (const line of lines) {
        if ((line.name || "").toLowerCase().includes(q)) {
            directMatch.add(line.id);
        }
    }
    const keep = new Set();
    for (const id of directMatch) {
        keep.add(id);
        let parentId = byId.get(id) && byId.get(id).parent_id;
        const seen = new Set();
        while (parentId && !seen.has(parentId)) {
            seen.add(parentId);
            keep.add(parentId);
            const parent = byId.get(parentId);
            parentId = parent ? parent.parent_id : null;
        }
    }
    for (const line of lines) {
        if (keep.has(line.id)) {
            continue;
        }
        let parentId = line.parent_id;
        const seen = new Set();
        while (parentId && !seen.has(parentId)) {
            seen.add(parentId);
            if (directMatch.has(parentId)) {
                keep.add(line.id);
                break;
            }
            const parent = byId.get(parentId);
            parentId = parent ? parent.parent_id : null;
        }
    }
    return keep;
}

export function sliceWindow(visible, opts) {
    const lines = visible || [];
    const total = lines.length;
    const rowHeight = (opts && opts.rowHeight != null)
        ? opts.rowHeight
        : ROW_HEIGHT;
    const overscan = (opts && opts.overscan != null) ? opts.overscan : OVERSCAN;
    if (!(rowHeight > 0) || total === 0) {
        return { lines, total, startIndex: 0, topPad: 0, bottomPad: 0 };
    }
    const scrollTop = Math.max(0, (opts && opts.scrollTop) || 0);
    const viewportPx = (opts && opts.viewportPx) || DEFAULT_VIEWPORT_PX;
    const viewportRows = Math.ceil(viewportPx / rowHeight);
    let startIndex = Math.floor(scrollTop / rowHeight) - overscan;
    if (startIndex < 0) {
        startIndex = 0;
    }
    let endIndex = startIndex + viewportRows + 2 * overscan;
    if (endIndex > total) {
        endIndex = total;
    }
    if (startIndex > endIndex) {
        startIndex = Math.max(0, endIndex - 1);
    }
    return {
        lines: lines.slice(startIndex, endIndex),
        total,
        startIndex,
        topPad: startIndex * rowHeight,
        bottomPad: (total - endIndex) * rowHeight,
    };
}

export function variantCellRole(value, higherIsBetter) {
    if (typeof value !== "number") {
        return null;
    }
    if (value === 0) {
        return "muted";
    }
    let favourable;
    if (higherIsBetter === true) {
        favourable = value > 0;
    } else if (higherIsBetter === false) {
        favourable = value < 0;
    } else {
        favourable = value > 0;
    }
    return favourable ? "good" : "bad";
}
