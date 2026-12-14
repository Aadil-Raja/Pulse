import { compatOrm } from "./compat";
import { Component, onWillStart, useState } from "@odoo/owl";
import { user } from "@web/core/user";
import { session as odsSession } from "@web/session";
import { cookie as odsCookie } from "@web/core/browser/cookie";
function odsActiveCompany() {
    const uc = odsSession.user_companies || {};
    const allowed = uc.allowed_companies || {};
    const cids = String(odsCookie.get("cids") || "").split(/[-,]/).map(Number).filter((id) => allowed[id]);
    const id = cids[0] || uc.current_company;
    return allowed[id] || { id };
}
import { useService } from "@web/core/utils/hooks";
import { download } from "@web/core/network/download";
import { RecordSelector } from "@web/core/record_selectors/record_selector";
import { Dropdown } from "@web/core/dropdown/dropdown";
import { DropdownItem } from "@web/core/dropdown/dropdown_item";
import { DateTimeInput } from "@web/core/datetime/datetime_input";

export async function readGroup(orm, model, domain, fields, groupby, opts = {}) {
    const kwargs = { lazy: false };
    if (opts.orderby) {
        kwargs.orderby = opts.orderby;
    }
    if (opts.limit) {
        kwargs.limit = opts.limit;
    }
    if (opts.context) {
        kwargs.context = opts.context;
    }
    const rows = await orm.readGroup(model, domain, fields, groupby, kwargs);
    return rows.map((row) => {
        const out = { ...row, __count: row.__count || 0, __range: row.__range || {}, __domain: row.__domain || [] };
        for (const f of fields) {
            const k = f.split(":")[0];
            out[k] = row[k] || 0;
        }
        return out;
    });
}

const { DateTime } = luxon;
const LIMIT = 5000;
const LINES_LIMIT = 2000;

export const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
const NUM_TYPES = new Set(["num", "qty", "pct"]);
const isNumType = (type) => NUM_TYPES.has(type);

export function formatCell(type, value) {
    if (value === "" || value === null || value === undefined || value === false) {
        return "";
    }
    if (type === "num") {
        return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(round2(value));
    }
    if (type === "qty") {
        return new Intl.NumberFormat("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 3 }).format(value);
    }
    if (type === "pct") {
        return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value)}%`;
    }
    if (type === "date") {
        const d = DateTime.fromISO(String(value).replace(" ", "T"), { zone: String(value).length > 10 ? "utc" : "local" });
        return d.isValid ? d.toLocal().toFormat("dd/MM/yyyy", { numberingSystem: "latn" }) : String(value);
    }
    return String(value);
}

const esc = (v) => String(v === null || v === undefined ? "" : v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const escMixed = (v) => esc(String(v === null || v === undefined ? "" : v).trim().replace(/[\u2066\u2069]/g, "").replace(/\s*\(([^()]*)\)/g, " - $1"))
    .replace(/(?<![A-Za-z])(?:[0-9][0-9.,:/\- \u2013%]*[0-9%]|[0-9])/g, (m) => '<span class="o17lx-lat">' + m + "</span>");

export function exportTableExcel({ columns, rows, totals }, title, subtitle, totalLabel) {
    const value = (col, v) => (v === null || v === undefined || v === false || v === "" ? "" : isNumType(col.type) ? round2(Number(v) || 0) : formatCell(col.type, v));
    const out = rows.map((row) => ({
        indent: row.level || 0,
        title: formatCell(columns[0].type, row.values[0]),
        values: columns.slice(1).map((col, i) => ({ value: value(col, row.values[i + 1]), is_bold: !!row.bold })),
    }));
    if (totals) {
        out.push({ indent: 0, title: totals[0] || totalLabel, values: columns.slice(1).map((col, i) => ({ value: value(col, totals[i + 1]), is_bold: true })) });
    }
    const payload = {
        title: String(title).replace(/[[\]:*?/\\]/g, " ").slice(0, 31), model: subtitle || title,
        measure_count: 1, origin_count: 1, col_group_headers: [],
        measure_headers: columns.slice(1).map((c) => ({ title: c.label, is_bold: true })),
        origin_headers: [], rows: out,
    };
    download({ url: "/web/pivot/export_xlsx", data: { data: new Blob([JSON.stringify(payload)], { type: "application/json" }) } });
}

export async function exportTablePdf(orm, action, { columns, rows, totals }, title, subtitle, rtl, totalLabel, orientation) {
    const head = columns.map((c) => "<th" + (isNumType(c.type) ? ' class="o17lx-num"' : "") + ">" + escMixed(c.label) + "</th>").join("");
    const cell = (col, v, i) => {
        const num = isNumType(col.type);
        const cls = [num ? "o17lx-num" : "", num && Number(v) < 0 ? "o17lx-neg" : ""].filter(Boolean).join(" ");
        const text = formatCell(col.type, v);
        return "<td" + (cls ? ' class="' + cls + '"' : "") + ">" + (num ? esc(text) : escMixed(text)) + "</td>";
    };
    const body = rows.map((row) => {
        const cls = [row.bold ? "o17lx-bold" : "", row.cls && row.cls.includes("group") ? "o17lx-group" : "", row.cls && row.cls.includes("total") ? "o17lx-grand" : ""].filter(Boolean).join(" ");
        const cells = columns.map((col, i) => {
            if (i === 0) {
                const pad = (row.level || 0) * 4;
                return "<td" + (pad ? ' style="padding-' + (rtl ? "right" : "left") + ": " + (pad + 1.6) + 'mm"' : "") + ">" + escMixed(formatCell(col.type, row.values[0])) + "</td>";
            }
            return cell(col, row.values[i], i);
        }).join("");
        return "<tr" + (cls ? ' class="' + cls + '"' : "") + ">" + cells + "</tr>";
    }).join("");
    let foot = "";
    if (totals) {
        foot = '<tr class="o17lx-total">' + columns.map((col, i) => (i === 0 ? "<td>" + escMixed(totals[0] || totalLabel) + "</td>" : cell(col, totals[i], i))).join("") + "</tr>";
    }
    const clean = (v) => String(v || "").replace(/[\u2066\u2069]/g, "");
    const parts = (Array.isArray(subtitle) ? subtitle : [subtitle]).filter(Boolean);
    const sub = parts.map((p) => escMixed(clean(p))).join('<span class="o17lx-gap"></span>');
    const html = '<h2>' + escMixed(clean(title)) + '</h2><div class="o17lx-sub">' + sub + "</div><table><thead><tr>" + head + "</tr></thead><tbody>" + body + foot + "</tbody></table>";
    const [id] = await orm.create("x_ods_report_export", [{ x_name: clean(title), x_subtitle: false, x_html: html, x_rtl: !!rtl }]);
    const landscape = orientation ? orientation === "landscape" : columns.length > 6;
    const report = landscape ? "odoshare_reports.report_pdf_landscape" : "odoshare_reports.report_pdf_portrait";
    await action.doAction(report, { additionalContext: { active_ids: [id], active_id: id, active_model: "x_ods_report_export" } });
}

export const SALES = [1, 2, 3, 4, 5];
export const PURCHASES = [7, 8, 9, 10, 11];
export const REFUND_TYPES = ["out_refund", "in_refund"];
const KNOWN_LINES = new Set([...SALES, ...PURCHASES]);

export async function loadVatTags(orm) {
    const tags = await orm.searchRead(
        "account.account.tag",
        [["applicability", "=", "taxes"], ["country_id.code", "=", "SA"]],
        ["name", "tax_negate"],
        { context: { lang: "en_US", active_test: false } }
    );
    const info = {};
    for (const tag of tags) {
        const m = /^[+-]?(\d+)\.\s.*\((Base|Tax)\)$/.exec((tag.name || "").trim());
        if (m && KNOWN_LINES.has(Number(m[1]))) {
            info[tag.id] = { line: Number(m[1]), kind: m[2] === "Base" ? "base" : "tax", negate: tag.tax_negate };
        }
    }
    const taxes = await orm.searchRead(
        "account.tax",
        [["type_tax_use", "in", ["sale", "purchase"]], ["amount_type", "in", ["percent", "division", "fixed"]],
            ["invoice_repartition_line_ids.tag_ids", "not in", Object.keys(info).map(Number)]],
        ["name", "amount", "type_tax_use"],
        { context: { lang: "en_US", active_test: false } }
    );
    const fallback = {};
    for (const tax of taxes) {
        const sale = tax.type_tax_use === "sale";
        const exempt = /exempt|معف/i.test(tax.name || "");
        const line = (tax.amount || 0) > 0 ? (sale ? 1 : 7) : exempt ? (sale ? 5 : 11) : (sale ? 3 : 10);
        fallback[tax.id] = { line, sign: sale ? -1 : 1 };
    }
    Object.defineProperty(info, "fallback", { value: fallback, enumerable: false });
    return info;
}

export function hasVat(tagInfo) {
    return !!(tagInfo && (Object.keys(tagInfo).length || Object.keys(tagInfo.fallback || {}).length));
}

export function vatItemsDomain(tagInfo, lines, kind) {
    const tagIds = Object.entries(tagInfo || {}).filter(([, i]) => lines.includes(i.line) && i.kind === kind).map(([id]) => Number(id));
    const taxIds = Object.entries((tagInfo && tagInfo.fallback) || {}).filter(([, i]) => lines.includes(i.line)).map(([id]) => Number(id));
    const parts = [];
    if (tagIds.length) {
        parts.push([["tax_tag_ids", "in", tagIds]]);
    }
    if (taxIds.length) {
        parts.push([[kind === "tax" ? "tax_line_id" : "tax_ids", "in", taxIds]]);
    }
    if (!parts.length) {
        return null;
    }
    return parts.length === 1 ? parts[0] : ["|", ...parts[0], ...parts[1]];
}

export async function readVat(orm, tagInfo, domain, extraGroupby, add) {
    const tagIds = Object.keys(tagInfo).map(Number);
    const fallback = tagInfo.fallback || {};
    const taxIds = Object.keys(fallback).map(Number);
    const posted = [...domain, ["parent_state", "=", "posted"]];
    const split = (dom) => [[...dom, ["move_id.move_type", "not in", REFUND_TYPES]], [...dom, ["move_id.move_type", "in", REFUND_TYPES]]];
    const jobs = [];
    if (tagIds.length) {
        const groupby = ["tax_tag_ids", "tax_tag_invert", ...extraGroupby];
        split([...posted, ["tax_tag_ids", "in", tagIds]]).forEach((dom, r) => jobs.push(
            readGroup(orm, "account.move.line", dom, ["balance:sum"], groupby, { lazy: false }).then((groups) => {
                for (const g of groups) {
                    const info = tagInfo[g.tax_tag_ids && g.tax_tag_ids[0]];
                    if (info) {
                        add(g, info.line, info.kind + (r ? "R" : ""), (g.balance || 0) * (info.negate ? -1 : 1) * (g.tax_tag_invert ? -1 : 1));
                    }
                }
            })));
    }
    if (taxIds.length) {
        for (const [field, kind] of [["tax_ids", "base"], ["tax_line_id", "tax"]]) {
            const groupby = [field, ...extraGroupby];
            split([...posted, [field, "in", taxIds]]).forEach((dom, r) => jobs.push(
                readGroup(orm, "account.move.line", dom, ["balance:sum"], groupby, { lazy: false }).then((groups) => {
                    for (const g of groups) {
                        const info = fallback[g[field] && g[field][0]];
                        if (info) {
                            add(g, info.line, kind + (r ? "R" : ""), (g.balance || 0) * info.sign);
                        }
                    }
                })));
        }
    }
    await Promise.all(jobs);
}

const ZATCA_LINES = {
    1: ["المبيعات الخاضعة للنسبة الأساسية", "Standard rated sales"],
    2: ["المبيعات للمواطنين (الخدمات الصحية الخاصة / التعليم الأهلي الخاص / المسكن الأول)", "Sales to citizens (private healthcare / private education / first house)"],
    3: ["المبيعات المحلية الخاضعة للنسبة الصفرية", "Zero rated domestic sales"],
    4: ["الصادرات", "Exports"],
    5: ["المبيعات المعفاة", "Exempt sales"],
    6: ["إجمالي المبيعات", "Total sales"],
    7: ["المشتريات الخاضعة للنسبة الأساسية", "Standard rated domestic purchases"],
    8: ["الاستيرادات الخاضعة للضريبة بالنسبة الأساسية والتي تدفع في الجمارك", "Imports subject to VAT paid at customs"],
    9: ["الاستيرادات الخاضعة للضريبة التي تطبق عليها آلية الاحتساب العكسي", "Imports subject to VAT accounted for through reverse charge mechanism"],
    10: ["المشتريات الخاضعة للنسبة الصفرية", "Zero rated purchases"],
    11: ["المشتريات المعفاة", "Exempt purchases"],
    12: ["إجمالي المشتريات", "Total purchases"],
    13: ["إجمالي ضريبة القيمة المضافة المستحقة عن الفترة الحالية", "Total VAT due for current period"],
    14: ["تصحيحات من الفترات السابقة (بين ±5,000 ريال سعودي)", "Corrections from previous period (between SAR ±5,000)"],
    15: ["ضريبة القيمة المضافة المرحّلة من الفترة / الفترات السابقة", "VAT credit carried forward from previous period(s)"],
    16: ["صافي الضريبة المستحقة (أو المستردة)", "Net VAT due (or claimed)"],
};

const TEXTS = {
    ar: {
        back: "رجوع", from: "من", to: "إلى", asOf: "حتى تاريخ", period: "الفترة",
        presets: { today: "اليوم", this_month: "هذا الشهر", last_month: "الشهر الماضي", this_quarter: "هذا الربع", last_quarter: "الربع الماضي", this_year: "هذه السنة", last_year: "السنة الماضية", custom: "فترة مخصصة" },
        uptoPresets: { today: "اليوم", last_month: "نهاية الشهر الماضي", last_quarter: "نهاية الربع الماضي", last_year: "نهاية السنة الماضية", custom: "تاريخ مخصص" },
        groupby: "التجميع", none: "بدون", sub: "التفصيل", compare: "مقارنة بالفترة السابقة", previous: "الفترة السابقة", change: "التغير %",
        search: "بحث في النتائج…", total: "الإجمالي", excel: "Excel", pdf: "PDF", pdfPortrait: "PDF طولي", pdfLandscape: "PDF عرضي", export: "تصدير", printed: "تاريخ الإصدار", refresh: "تحديث", expandAll: "فتح الكل", collapseAll: "إغلاق الكل",
        loading: "جارٍ التحميل…", noData: "لا توجد بيانات لهذه الاختيارات", choosePartner: (who) => `اختر ${who} من الخانة «${who}» بالأعلى لعرض كشف حسابه.`, undefined: "غير محدد", all: "الكل", choose: "اختر…", product: "المنتج", partner: "الشريك", warehouse: "المستودع", category: "فئة المنتج",
        limit: (n) => `تُعرض أول ${n} سطر فقط؛ ضيّق الفترة أو اختر شريكاً لعرض الباقي.`,
        unavailable: "هذا التقرير غير متاح في قاعدة البيانات الحالية.", error: "تعذر تحميل التقرير",
        opening: "رصيد أول المدة", closing: "رصيد آخر المدة", debit: "مدين", credit: "دائن", balance: "الرصيد", date: "التاريخ", document: "المستند / البيان",
        due: "تاريخ الاستحقاق", account: "الحساب", label: "البيان", inQty: "وارد", outQty: "صادر", fromLoc: "من", toLoc: "إلى", productRef: "المنتج / المرجع",
        openingDebit: "أول المدة مدين", openingCredit: "أول المدة دائن", periodDebit: "حركة الفترة مدين", periodCredit: "حركة الفترة دائن", closingDebit: "آخر المدة مدين", closingCredit: "آخر المدة دائن",
        undistributed: "أرباح (خسائر) سنوات سابقة غير موزعة",
        aged: ["غير مستحق", "من 1 إلى 30 يوماً", "من 31 إلى 60 يوماً", "من 61 إلى 90 يوماً", "من 91 إلى 120 يوماً", "أكثر من 120 يوماً"], agedNote: "المبالغ هي المتبقي غير المسدد حالياً من المستندات المؤرخة حتى التاريخ المختار.",
        collections: { person: "المندوب / الفاتورة", customer: "العميل", payment: "السداد", amount: "المبلغ المحصّل", count: (n) => `عدد السندات: ${n}` },
        zatca: { line: "البند", amount: "المبلغ (ريال سعودي)", adjust: "مبلغ التعديل (ريال سعودي)", vat: "مبلغ ضريبة القيمة المضافة (ريال سعودي)", noTags: "لا توجد في قاعدة البيانات شبكات ضريبة القيمة المضافة السعودية (حزمة المحاسبة السعودية l10n_sa).", manual: "البندان 14 و15 يُكتبان يدوياً للحساب فقط ولا يُحفظان." },
        pnl: { item: "البند", amount: "المبلغ", income: "الإيرادات", cost: "تكلفة الإيرادات", gross: "مجمل الربح", otherIncome: "إيرادات أخرى", expenses: "المصروفات", depreciation: "الإهلاك", net: "صافي الربح (الخسارة)" },
        bs: { item: "البند", amount: "المبلغ", assets: "الأصول", currentAssets: "الأصول المتداولة", fixedAssets: "الأصول الثابتة", nonCurrentAssets: "الأصول غير المتداولة الأخرى", liabilities: "الالتزامات", currentLiabilities: "الالتزامات المتداولة", nonCurrentLiabilities: "الالتزامات غير المتداولة", equity: "حقوق الملكية", currentEarnings: "أرباح (خسائر) السنة الحالية", previousEarnings: "أرباح (خسائر) سنوات سابقة غير موزعة", totalLE: "إجمالي الالتزامات وحقوق الملكية" },
        cf: { item: "البند", amount: "المبلغ", operating: "التدفقات النقدية من الأنشطة التشغيلية", investing: "التدفقات النقدية من الأنشطة الاستثمارية", financing: "التدفقات النقدية من الأنشطة التمويلية", net: "صافي التغير في النقدية", opening: "النقدية وما في حكمها أول المدة", closing: "النقدية وما في حكمها آخر المدة", total: "الإجمالي", note: "الطريقة المباشرة: حركة حسابات النقدية والبنوك مصنّفة حسب الحساب المقابل في القيد. الحساب الذي عليه وسم الأنشطة (تشغيلية / استثمارية / تمويلية) يتبع وسمه، وغيره حسب نوعه: الأصول الثابتة وغير المتداولة استثمارية، وحقوق الملكية والالتزامات غير المتداولة تمويلية، والباقي تشغيلية." },
        eq: { item: "البند", opening: "الرصيد أول المدة", profit: "صافي ربح (خسارة) الفترة", increase: "الزيادات", decrease: "التخفيضات والتوزيعات", closing: "الرصيد آخر المدة", earnings: "الأرباح (الخسائر) المبقاة", total: "إجمالي حقوق الملكية", note: "الأرباح المبقاة = كل الإيرادات ناقص المصروفات حتى التاريخ مع حساب الأرباح غير الموزعة؛ ورصيد آخر المدة يساوي حقوق الملكية في قائمة المركز المالي." },
        vs: { quarter: "الربع", period: "الفترة", sales: "إجمالي المبيعات", salesTax: "ضريبة المبيعات", purchases: "إجمالي المشتريات", purchTax: "ضريبة المشتريات", net: "صافي الضريبة (مستحقة + / مستردة −)", deadline: "آخر موعد للتقديم", status: "الحالة", notYet: "لم ينته الربع", due: "مطلوب تقديمه", passed: "انتهى موعد التقديم", note: "الأرقام من شبكات ضريبة القيمة المضافة السعودية للقيود المرحّلة، بعد خصم المرتجعات. «انتهى موعد التقديم» تعني مرور الموعد فقط، ولا تعني أن الإقرار لم يُقدَّم." },
        sv: { product: "المنتج / الفئة", qty: "الكمية", cost: "متوسط التكلفة", value: "القيمة", noCateg: "بدون فئة", opening: "قيمة أول المدة", in: "الوارد", out: "الصادر (التكلفة)", adjust: "تعديلات التقييم", closing: "قيمة آخر المدة", qtySold: "الكمية المباعة", sales: "صافي المبيعات", cogs: "تكلفة البضاعة المباعة", gross: "مجمل الربح", margin: "هامش الربح %", account: "حساب تقييم المخزون / الفئة", stockValue: "قيمة المخزون (المخازن)", glValue: "رصيد الحساب (الحسابات)", diff: "الفرق",
            valNote: "قيمة المخزون حسب طريقة التكلفة لكل منتج (قياسية / متوسط / الوارد أولاً) حتى التاريخ المختار.",
            movesNote: "الوارد والصادر من حركات المخزون المنفّذة بقيمتها؛ تعديلات التقييم = آخر المدة − أول المدة − الوارد + الصادر (تغيير التكلفة وإعادة التقييم).",
            cogsNote: "التكلفة من قيمة البضاعة المسلّمة للعملاء ناقص المرتجعات منهم في الفترة؛ المبيعات من بنود فواتير العملاء المرحّلة بعد خصم الإشعارات الدائنة.",
            diffNote: "مقارنة قيمة المخزون في المخازن برصيد حساب تقييم المخزون في الحسابات حتى التاريخ. في التقييم الدوري (periodic) يظهر الفرق حتى يُرحَّل قيد إقفال المخزون، وفي التقييم الآلي (real time) يجب أن يكون الفرق صفراً." },
        fa: { month: "الشهر", revenue: "الإيرادات", cost: "تكلفة الإيرادات", gross: "مجمل الربح", grossM: "هامش مجمل الربح %", other: "إيرادات أخرى", expenses: "المصروفات", dep: "الإهلاك", net: "صافي الربح", netM: "هامش صافي الربح %",
            item: "البند", current: "الفترة الحالية", previous: "الفترة السابقة", change: "التغير", changeP: "التغير %", pnl: "قائمة الدخل", position: "المركز المالي (في آخر يوم من كل فترة)",
            assets: "إجمالي الأصول", liabilities: "إجمالي الالتزامات", equity: "حقوق الملكية", cash: "النقدية والبنوك", receivables: "ذمم العملاء", payables: "ذمم الموردين",
            profNote: "الإيرادات والتكاليف من القيود المرحّلة لكل شهر في الفترة.", compNote: "الفترة السابقة بنفس طول الفترة المختارة وقبلها مباشرة." },
        kpi: { groups: { liquidity: "مؤشرات السيولة", profitability: "مؤشرات الربحية", leverage: "مؤشرات المديونية", efficiency: "مؤشرات الكفاءة التشغيلية", turnover: "معدلات الدوران" },
            current: "نسبة التداول", quick: "نسبة السيولة السريعة", cashRatio: "نسبة النقدية", wc: "رأس المال العامل",
            grossM: "هامش مجمل الربح", netM: "هامش صافي الربح", roa: "العائد على الأصول", roe: "العائد على حقوق الملكية",
            debt: "نسبة المديونية", de: "الديون إلى حقوق الملكية", eqRatio: "نسبة الملكية",
            assetTurn: "معدل دوران الأصول", opex: "نسبة المصروفات التشغيلية", costRatio: "نسبة تكلفة الإيرادات",
            invTurn: "معدل دوران المخزون", invDays: "متوسط فترة بقاء المخزون", arTurn: "معدل دوران الذمم المدينة", arDays: "متوسط فترة التحصيل", apTurn: "معدل دوران الذمم الدائنة", apDays: "متوسط فترة السداد",
            f: { current: "الأصول المتداولة ÷ الالتزامات المتداولة", quick: "(النقدية + ذمم العملاء) ÷ الالتزامات المتداولة", cashRatio: "النقدية ÷ الالتزامات المتداولة", wc: "الأصول المتداولة − الالتزامات المتداولة",
                grossM: "مجمل الربح ÷ الإيرادات", netM: "صافي الربح ÷ الإيرادات", roa: "صافي الربح ÷ إجمالي الأصول", roe: "صافي الربح ÷ حقوق الملكية",
                debt: "إجمالي الالتزامات ÷ إجمالي الأصول", de: "إجمالي الالتزامات ÷ حقوق الملكية", eqRatio: "حقوق الملكية ÷ إجمالي الأصول",
                assetTurn: "الإيرادات ÷ إجمالي الأصول", opex: "(المصروفات + الإهلاك) ÷ الإيرادات", costRatio: "تكلفة الإيرادات ÷ الإيرادات",
                invTurn: "تكلفة البضاعة المباعة ÷ متوسط المخزون", invDays: "أيام الفترة ÷ معدل دوران المخزون", arTurn: "الإيرادات ÷ متوسط ذمم العملاء", arDays: "أيام الفترة ÷ معدل دوران الذمم المدينة", apTurn: "المشتريات ÷ متوسط ذمم الموردين", apDays: "أيام الفترة ÷ معدل دوران الذمم الدائنة" },
            times: "مرة", days: "يوم", previous: "الفترة السابقة", formula: "المعادلة", value: "القيمة", name: "المؤشر",
            note: "الأرصدة في آخر يوم من الفترة، والإيرادات والمصروفات عن الفترة كلها. المتوسطات = (أول المدة + آخر المدة) ÷ 2. «—» تعني أن المقام صفر." },
        si: { product: "المنتج / الفئة", item: "البند", location: "الموقع / المنتج", date: "التاريخ", systemQty: "الكمية في النظام", counted: "الكمية المعدودة", diffQty: "فرق الكمية", diffValue: "قيمة الفرق",
            pending: "جرد مسجَّل لم يُطبَّق بعد", applied: "جرد مطبَّق في الفترة", incQty: "زيادة (كمية)", incValue: "زيادة (قيمة)", decQty: "نقص (كمية)", decValue: "نقص (قيمة)", netValue: "صافي القيمة",
            qty: "الكمية", value: "القيمة", buckets: ["حتى 30 يوماً", "31–60 يوماً", "61–90 يوماً", "91–180 يوماً", "أكثر من 180 يوماً"],
            onHand: "الرصيد الحالي", outQty: "الكمية الصادرة", outCount: "عدد مرات الصرف", lastOut: "آخر صرف", daysSince: "أيام منذ آخر صرف", fast: "أصناف سريعة الحركة (80% من الصادر)", slow: "أصناف بطيئة الحركة", dead: "أصناف راكدة (بلا صادر في الفترة)",
            incoming: "وارد متوقع", outgoing: "صادر متوقع", forecast: "الرصيد المتوقع", free: "المتاح للاستخدام",
            min: "الحد الأدنى", max: "الحد الأقصى", toOrder: "الكمية المطلوب طلبها", below: "تحت الحد الأدنى (يحتاج طلب)", ok: "ضمن الحدود", shortage: "نواقص بدون قاعدة إعادة طلب (الرصيد المتوقع بالسالب)",
            openV: "قيمة أول المدة", closeV: "قيمة آخر المدة", avgV: "متوسط المخزون", cogs: "تكلفة البضاعة المباعة", turnover: "معدل الدوران (مرة)", daysInStock: "أيام بقاء المخزون",
            countNote: "الجرد غير المطبَّق من الكميات المعدودة المسجَّلة على المواقع، والمطبَّق من حركات تسوية الجرد المنفّذة في الفترة.",
            adjNote: "كل حركة من أو إلى مواقع التسوية (تسوية الجرد والإتلاف والفاقد) في الفترة، بقيمتها.",
            agingNote: "عمر الكمية من تاريخ دخولها المخزن (أو موقعها) حتى تاريخ المرجع، والقيمة حسب تكلفة المنتج.", agingNoteFifo: "عمر كل كمية من تاريخ استلامها حتى تاريخ المرجع، والقيمة هي قيمة الاستلام المتبقية (FIFO) لكل الشركة، فلا يُطبّق فلتر المستودع.", agingUpTo: (n) => `حتى ${n} يوماً`, agingRange: (a, b) => `${a}–${b} يوماً`, agingOver: (n) => `أكثر من ${n} يوماً`, agingCols: "الأعمدة", agingStd: "30، 60، 90، 180 يوماً", agingEvery: (n) => `كل ${n} يوماً`, agingBasis: "الأساس", agingQuant: "تاريخ دخول الكمية (حسب الموقع)", agingFifo: "طبقات الاستلام FIFO (الشركة)", agingMeasure: "القيم", agingValue: "القيمة", agingQty: "الكمية", agingShow: "العرض", agingAll: "كل المنتجات", agingOld: "ما له مخزون في العمود الأقدم",
            moveNote: "السريعة: الأصناف الأعلى صرفاً التي تمثل معاً 80% من الكميات الصادرة في الفترة؛ البطيئة: باقي الأصناف التي صُرف منها؛ الراكدة: لها رصيد ولم يُصرف منها شيء في الفترة.",
            forecastNote: "الوارد والصادر المتوقع من الاستلامات والتسليمات وأوامر التحويل المؤكدة التي لم تُنفّذ بعد.",
            reorderNote: "من قواعد إعادة الطلب: الرصيد المتوقع مقابل الحد الأدنى والأقصى، والنواقص للأصناف التي ليس لها قاعدة ورصيدها المتوقع بالسالب.",
            turnNote: "معدل الدوران = تكلفة البضاعة المباعة ÷ متوسط قيمة المخزون؛ أيام البقاء = أيام الفترة ÷ معدل الدوران." },
        sp: { person: "مسؤول المبيعات / العميل", quotes: "عروض الأسعار", confirmed: "المؤكدة", cancelled: "الملغاة", conversion: "نسبة التحويل %", quoted: "قيمة العروض", won: "قيمة المؤكد",
            lastInvoice: "آخر فاتورة", invoices: "عدد الفواتير (12 شهراً قبل الفترة)", amount: "قيمتها", daysSince: "أيام بلا شراء", customers: (n) => (n === 1 ? "عميل واحد" : n === 2 ? "عميلان" : n <= 10 ? `${n} عملاء` : `${n} عميلاً`),
            convNote: "عروض الأسعار التي أُنشئت في الفترة حسب تاريخ الطلب: المؤكدة منها (أوامر بيع) والملغاة ونسبة التحويل = المؤكدة ÷ كل العروض.",
            inactiveNote: "العملاء الذين اشتروا في الاثني عشر شهراً السابقة لبداية الفترة ولم تصدر لهم أي فاتورة خلال الفترة، تحت مسؤول المبيعات في آخر فاتورة لهم." },
        months: ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"],
        quarters: ["الربع الأول", "الربع الثاني", "الربع الثالث", "الربع الرابع"],
        countSuffix: (n) => `(${n})`,
    },
    en: {
        back: "Back", from: "From", to: "To", asOf: "As of", period: "Period",
        presets: { today: "Today", this_month: "This month", last_month: "Last month", this_quarter: "This quarter", last_quarter: "Last quarter", this_year: "This year", last_year: "Last year", custom: "Custom period" },
        uptoPresets: { today: "Today", last_month: "End of last month", last_quarter: "End of last quarter", last_year: "End of last year", custom: "Custom date" },
        groupby: "Group by", none: "None", sub: "Details", compare: "Compare with previous period", previous: "Previous period", change: "Change %",
        search: "Search the results…", total: "Total", excel: "Excel", pdf: "PDF", pdfPortrait: "PDF portrait", pdfLandscape: "PDF landscape", export: "Export", printed: "Issued on", refresh: "Refresh", expandAll: "Expand all", collapseAll: "Collapse all",
        loading: "Loading…", noData: "No data for these choices", choosePartner: (who) => `Choose the ${who.toLowerCase()} in the «${who}» box above to show the statement.`, undefined: "Undefined", all: "All", choose: "Choose…", product: "Product", partner: "Partner", warehouse: "Warehouse", category: "Product category",
        limit: (n) => `Only the first ${n} lines are shown; narrow the period or choose a partner to see the rest.`,
        unavailable: "This report is not available in the current database.", error: "The report could not be loaded",
        opening: "Opening balance", closing: "Closing balance", debit: "Debit", credit: "Credit", balance: "Balance", date: "Date", document: "Document / label",
        due: "Due date", account: "Account", label: "Label", inQty: "In", outQty: "Out", fromLoc: "From", toLoc: "To", productRef: "Product / reference",
        openingDebit: "Opening debit", openingCredit: "Opening credit", periodDebit: "Period debit", periodCredit: "Period credit", closingDebit: "Closing debit", closingCredit: "Closing credit",
        undistributed: "Undistributed profits (losses) of previous years",
        aged: ["Not due", "1–30 days", "31–60 days", "61–90 days", "91–120 days", "Over 120 days"], agedNote: "Amounts are what is still unpaid today on documents dated up to the chosen date.",
        collections: { person: "Salesperson / invoice", customer: "Customer", payment: "Payment", amount: "Collected", count: (n) => `${n} payment(s)` },
        zatca: { line: "Line", amount: "Amount (SAR)", adjust: "Adjustment (SAR)", vat: "VAT amount (SAR)", noTags: "The Saudi VAT tax grids (Saudi accounting package l10n_sa) are not in the database.", manual: "Lines 14 and 15 are typed for the calculation only and are not saved." },
        pnl: { item: "Item", amount: "Amount", income: "Revenue", cost: "Cost of revenue", gross: "Gross profit", otherIncome: "Other income", expenses: "Expenses", depreciation: "Depreciation", net: "Net profit (loss)" },
        bs: { item: "Item", amount: "Amount", assets: "Assets", currentAssets: "Current assets", fixedAssets: "Fixed assets", nonCurrentAssets: "Other non-current assets", liabilities: "Liabilities", currentLiabilities: "Current liabilities", nonCurrentLiabilities: "Non-current liabilities", equity: "Equity", currentEarnings: "Current year earnings", previousEarnings: "Previous years unallocated earnings", totalLE: "Total liabilities and equity" },
        cf: { item: "Item", amount: "Amount", operating: "Cash flows from operating activities", investing: "Cash flows from investing activities", financing: "Cash flows from financing activities", net: "Net change in cash", opening: "Cash and cash equivalents, opening", closing: "Cash and cash equivalents, closing", total: "Total", note: "Direct method: the movements of the cash and bank accounts classified by the counterpart account of each entry. An account tagged with an activity (operating / investing / financing) follows its tag; others follow their type: fixed and non-current assets are investing, equity and non-current liabilities are financing, the rest is operating." },
        eq: { item: "Item", opening: "Opening balance", profit: "Net profit (loss) of the period", increase: "Increases", decrease: "Decreases and distributions", closing: "Closing balance", earnings: "Retained earnings", total: "Total equity", note: "Retained earnings = all income minus expenses up to the date, with the undistributed profits account; the closing balance equals the equity of the balance sheet." },
        vs: { quarter: "Quarter", period: "Period", sales: "Total sales", salesTax: "Sales VAT", purchases: "Total purchases", purchTax: "Purchase VAT", net: "Net VAT (due + / claimed −)", deadline: "Filing deadline", status: "Status", notYet: "Quarter not over", due: "To file", passed: "Deadline passed", note: "Figures from the Saudi VAT tax grids of posted entries, net of returns. \"Deadline passed\" only means the date is past, not that the return was not filed." },
        sv: { product: "Product / category", qty: "Quantity", cost: "Average cost", value: "Value", noCateg: "No category", opening: "Opening value", in: "In", out: "Out (cost)", adjust: "Valuation adjustments", closing: "Closing value", qtySold: "Quantity sold", sales: "Net sales", cogs: "Cost of goods sold", gross: "Gross profit", margin: "Margin %", account: "Stock valuation account / category", stockValue: "Stock value (inventory)", glValue: "Account balance (accounting)", diff: "Difference",
            valNote: "Stock value by the cost method of each product (standard / average / FIFO) up to the chosen date.",
            movesNote: "In and out from the done stock moves at their value; adjustments = closing − opening − in + out (cost changes and revaluations).",
            cogsNote: "Cost from the value of the goods delivered to customers less their returns in the period; sales from the posted customer invoice lines net of credit notes.",
            diffNote: "Stock value in the inventory compared with the balance of the stock valuation account up to the date. With periodic valuation the difference stays until the inventory closing entry is posted; with real-time valuation it should be zero." },
        fa: { month: "Month", revenue: "Revenue", cost: "Cost of revenue", gross: "Gross profit", grossM: "Gross margin %", other: "Other income", expenses: "Expenses", dep: "Depreciation", net: "Net profit", netM: "Net margin %",
            item: "Item", current: "Current period", previous: "Previous period", change: "Change", changeP: "Change %", pnl: "Income statement", position: "Financial position (at the last day of each period)",
            assets: "Total assets", liabilities: "Total liabilities", equity: "Equity", cash: "Cash and banks", receivables: "Receivables", payables: "Payables",
            profNote: "Income and costs from the posted entries of each month of the period.", compNote: "The previous period has the length of the chosen period and ends just before it." },
        kpi: { groups: { liquidity: "Liquidity ratios", profitability: "Profitability ratios", leverage: "Leverage ratios", efficiency: "Operating efficiency", turnover: "Turnover ratios" },
            current: "Current ratio", quick: "Quick ratio", cashRatio: "Cash ratio", wc: "Working capital",
            grossM: "Gross margin", netM: "Net margin", roa: "Return on assets", roe: "Return on equity",
            debt: "Debt ratio", de: "Debt to equity", eqRatio: "Equity ratio",
            assetTurn: "Asset turnover", opex: "Operating expense ratio", costRatio: "Cost of revenue ratio",
            invTurn: "Inventory turnover", invDays: "Days inventory outstanding", arTurn: "Receivables turnover", arDays: "Days sales outstanding", apTurn: "Payables turnover", apDays: "Days payables outstanding",
            f: { current: "Current assets ÷ current liabilities", quick: "(Cash + receivables) ÷ current liabilities", cashRatio: "Cash ÷ current liabilities", wc: "Current assets − current liabilities",
                grossM: "Gross profit ÷ revenue", netM: "Net profit ÷ revenue", roa: "Net profit ÷ total assets", roe: "Net profit ÷ equity",
                debt: "Total liabilities ÷ total assets", de: "Total liabilities ÷ equity", eqRatio: "Equity ÷ total assets",
                assetTurn: "Revenue ÷ total assets", opex: "(Expenses + depreciation) ÷ revenue", costRatio: "Cost of revenue ÷ revenue",
                invTurn: "Cost of goods sold ÷ average inventory", invDays: "Days of the period ÷ inventory turnover", arTurn: "Revenue ÷ average receivables", arDays: "Days of the period ÷ receivables turnover", apTurn: "Purchases ÷ average payables", apDays: "Days of the period ÷ payables turnover" },
            times: "times", days: "days", previous: "Previous period", formula: "Formula", value: "Value", name: "Ratio",
            note: "Balances at the last day of the period; income and expenses for the whole period. Averages = (opening + closing) ÷ 2. \"—\" means the denominator is zero." },
        si: { product: "Product / category", item: "Item", location: "Location / product", date: "Date", systemQty: "System quantity", counted: "Counted quantity", diffQty: "Quantity difference", diffValue: "Difference value",
            pending: "Counts recorded, not applied yet", applied: "Counts applied in the period", incQty: "Increase (qty)", incValue: "Increase (value)", decQty: "Decrease (qty)", decValue: "Decrease (value)", netValue: "Net value",
            qty: "Quantity", value: "Value", buckets: ["Up to 30 days", "31–60 days", "61–90 days", "91–180 days", "Over 180 days"],
            onHand: "On hand", outQty: "Quantity out", outCount: "Times issued", lastOut: "Last issue", daysSince: "Days since last issue", fast: "Fast-moving items (80% of the outgoing)", slow: "Slow-moving items", dead: "Non-moving items (nothing out in the period)",
            incoming: "Incoming", outgoing: "Outgoing", forecast: "Forecast", free: "Free to use",
            min: "Minimum", max: "Maximum", toOrder: "To order", below: "Below minimum (to order)", ok: "Within limits", shortage: "Shortages without a reordering rule (negative forecast)",
            openV: "Opening value", closeV: "Closing value", avgV: "Average inventory", cogs: "Cost of goods sold", turnover: "Turnover (times)", daysInStock: "Days in stock",
            countNote: "Counts not applied come from the counted quantities recorded on the locations; applied counts from the inventory adjustment moves done in the period.",
            adjNote: "Every move from or to the adjustment locations (inventory adjustment, scrap, loss) in the period, with its value.",
            agingNote: "Age of the quantity since it entered the stock (or its location) until the reference date; value by the product cost.", agingNoteFifo: "Age of each quantity since its receipt until the reference date; the value is the remaining receipt value (FIFO) of the whole company, so the warehouse filter does not apply.", agingUpTo: (n) => `Up to ${n} days`, agingRange: (a, b) => `${a}–${b} days`, agingOver: (n) => `Over ${n} days`, agingCols: "Columns", agingStd: "30, 60, 90, 180 days", agingEvery: (n) => `Every ${n} days`, agingBasis: "Basis", agingQuant: "Date the quantity came in (by location)", agingFifo: "FIFO receipt layers (company)", agingMeasure: "Figures", agingValue: "Value", agingQty: "Quantity", agingShow: "Show", agingAll: "All products", agingOld: "Stock in the oldest column",
            moveNote: "Fast: the most issued items that together make 80% of the quantities out in the period; slow: the other items issued; non-moving: in stock with nothing out in the period.",
            forecastNote: "Incoming and outgoing from the confirmed receipts, deliveries and transfers not done yet.",
            reorderNote: "From the reordering rules: forecast against the minimum and maximum; shortages for the items without a rule and a negative forecast.",
            turnNote: "Turnover = cost of goods sold ÷ average inventory value; days in stock = days of the period ÷ turnover." },
        sp: { person: "Salesperson / customer", quotes: "Quotations", confirmed: "Confirmed", cancelled: "Cancelled", conversion: "Conversion %", quoted: "Quoted amount", won: "Confirmed amount",
            lastInvoice: "Last invoice", invoices: "Invoices (12 months before the period)", amount: "Their amount", daysSince: "Days without buying", customers: (n) => `${n} customer(s)`,
            convNote: "Quotations created in the period by order date: those confirmed (sales orders), cancelled, and the conversion = confirmed ÷ all quotations.",
            inactiveNote: "Customers who bought in the twelve months before the start of the period and got no invoice during the period, under the salesperson of their last invoice." },
        months: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
        quarters: ["Q1", "Q2", "Q3", "Q4"],
        countSuffix: (n) => `(${n})`,
    },
};

const CASH_DOMAIN = ["|", ["account_id.account_type", "=", "asset_cash"], "&", ["journal_id.type", "in", ["bank", "cash"]], ["account_id.account_type", "not in", ["asset_receivable", "liability_payable"]]];
const CF_INVESTING = ["asset_fixed", "asset_non_current"];
const CF_FINANCING = ["equity", "equity_unaffected", "liability_non_current"];
const PNL_TYPES = ["income", "income_other", "expense", "expense_depreciation", "expense_direct_cost"];

export class ReportView extends Component {
    static template = "odoshare_reports.ReportView";
    static components = { RecordSelector, DateTimeInput, Dropdown, DropdownItem };
    static props = { def: Object, section: Object, lang: String, onBack: Function };

    setup() {
        this.orm = compatOrm(useService("orm"));
        this.action = useService("action");
        this.isArabic = this.props.lang === "ar";
        this.t = TEXTS[this.isArabic ? "ar" : "en"];
        this.fieldsCache = {};
        const d = this.def;
        let preset = d.period || (this.dateMode === "upto" ? "today" : "this_year");
        let range = this.presetRange(preset);
        if (d.ods_from && d.ods_to) {
            preset = "custom";
            range = this.dateMode === "upto" ? { from: false, to: d.ods_to } : { from: d.ods_from, to: d.ods_to };
        }
        this.state = useState({
            preset,
            from: range.from, to: range.to,
            partnerId: false, productId: false, warehouseId: false, categId: false,
            opts: Object.fromEntries((d.options || []).map((o) => [o.key, o.default])),
            groupby: d.groupby || (d.kind === "analysis" && d.groupbys ? d.groupbys[0].key : (d.kind === "docs" ? "" : false)),
            sub: "", compare: false, search: "",
            loading: true, error: false, table: null,
            manual: { c14: 0, c15: 0 },
            exporting: false,
        });
        for (const name of ["fmtCell", "cellValue", "toggle", "onPreset", "setDate", "setPartner", "setProduct", "setWarehouse", "setCateg", "setOpt", "onGroupby", "onSub", "onCompare", "onSearch", "reload", "exportExcel", "exportPdf", "onManual", "expandAll", "label", "periodText", "isNum"]) {
            this[name] = this[name].bind(this);
        }
        onWillStart(() => this.reload());
    }

    get def() {
        return this.props.def;
    }
    get dateMode() {
        return this.def.dateMode || "range";
    }
    label(l) {
        return l ? l[this.isArabic ? "ar" : "en"] : "";
    }
    get companyId() {
        return odsActiveCompany().id;
    }
    get today() {
        return DateTime.local().startOf("day");
    }

    presetRange(preset) {
        const today = this.today;
        const iso = (d) => d.toISODate();
        const qStart = (d) => d.set({ month: 3 * Math.floor((d.month - 1) / 3) + 1 }).startOf("month");
        if (this.dateMode === "upto") {
            const to = {
                today, last_month: today.minus({ months: 1 }).endOf("month"),
                last_quarter: qStart(today).minus({ days: 1 }), last_year: today.minus({ years: 1 }).endOf("year"),
            }[preset] || today;
            return { from: false, to: iso(to.startOf("day")) };
        }
        let from, to;
        switch (preset) {
            case "today": from = to = today; break;
            case "last_month": from = today.minus({ months: 1 }).startOf("month"); to = from.endOf("month"); break;
            case "this_quarter": from = qStart(today); to = from.plus({ months: 2 }).endOf("month"); break;
            case "last_quarter": from = qStart(today).minus({ months: 3 }); to = from.plus({ months: 2 }).endOf("month"); break;
            case "this_year": from = today.startOf("year"); to = today.endOf("year"); break;
            case "last_year": from = today.minus({ years: 1 }).startOf("year"); to = from.endOf("year"); break;
            default: from = today.startOf("month"); to = today.endOf("month");
        }
        return { from: iso(from.startOf("day")), to: iso(to.startOf("day")) };
    }
    get presetOptions() {
        const p = this.dateMode === "upto" ? this.t.uptoPresets : this.t.presets;
        return Object.entries(p).filter(([k]) => this.dateMode === "upto" || k !== "today").map(([key, label]) => ({ key, label }));
    }
    get fromDate() {
        return this.state.from ? DateTime.fromISO(this.state.from) : false;
    }
    get toDate() {
        return DateTime.fromISO(this.state.to);
    }
    get previousRange() {
        const from = this.fromDate;
        const to = this.toDate;
        if (from.day === 1 && to.plus({ days: 1 }).day === 1) {
            const months = Math.round(to.plus({ days: 1 }).diff(from, "months").months);
            const pFrom = from.minus({ months });
            return { from: pFrom.toISODate(), to: from.minus({ days: 1 }).toISODate() };
        }
        const days = Math.round(to.diff(from, "days").days) + 1;
        return { from: from.minus({ days }).toISODate(), to: from.minus({ days: 1 }).toISODate() };
    }
    fiscalYearStart(isoDate) {
        const d = DateTime.fromISO(isoDate);
        const lastMonth = Number(this.companyInfo.fiscalyear_last_month || 12);
        const lastDay = Number(this.companyInfo.fiscalyear_last_day || 31);
        let end = DateTime.fromObject({ year: d.year, month: lastMonth, day: 1 }).endOf("month");
        end = end.set({ day: Math.min(lastDay, end.day) }).startOf("day");
        if (end < d) {
            end = end.plus({ years: 1 });
        }
        return end.minus({ years: 1 }).plus({ days: 1 }).toISODate();
    }
    periodText() {
        const f = (iso) => (iso ? DateTime.fromISO(iso).toFormat("dd/MM/yyyy", { numberingSystem: "latn" }) : "");
        if (this.dateMode === "none") {
            return "";
        }
        if (this.dateMode === "upto") {
            return `${this.t.asOf} \u2066${f(this.state.to)}\u2069`;
        }
        return `\u2066${f(this.state.from)} – ${f(this.state.to)}\u2069`;
    }

    onPreset(ev) {
        this.state.preset = ev.target.value;
        if (ev.target.value !== "custom") {
            Object.assign(this.state, this.presetRange(ev.target.value));
            this.reload();
        }
    }
    setDate(which, value) {
        if (!value) {
            return;
        }
        this.state[which] = value.toISODate();
        this.state.preset = "custom";
        this.reload();
    }
    setPartner(id) {
        this.state.partnerId = id || false;
        this.reload();
    }
    setProduct(id) {
        this.state.productId = id || false;
        this.reload();
    }
    setWarehouse(id) {
        this.state.warehouseId = id || false;
        this.reload();
    }
    setCateg(id) {
        this.state.categId = id || false;
        this.reload();
    }
    setOpt(key, value) {
        this.state.opts[key] = value;
        this.reload();
    }
    get optionDefs() {
        return (this.def.options || []).map((o) => ({
            key: o.key, label: o.label(this.t), choices: o.choices(this.t).map(([value, label]) => ({ value, label })),
        }));
    }
    onGroupby(ev) {
        this.state.groupby = ev.target.value;
        if (this.state.sub === ev.target.value) {
            this.state.sub = "";
        }
        this.reload();
    }
    onSub(ev) {
        this.state.sub = ev.target.value;
        this.reload();
    }
    onCompare(ev) {
        this.state.compare = ev.target.checked;
        this.reload();
    }
    onSearch(ev) {
        this.state.search = ev.target.value;
    }
    onManual(key, ev) {
        const v = parseFloat(String(ev.target.value).replace(/,/g, ""));
        this.state.manual[key] = isNaN(v) ? 0 : v;
    }
    get groupbyOptions() {
        return (this.def.groupbys || []).map((g) => ({ key: g.key, label: this.label(g.label) }));
    }
    get canCompare() {
        return ["analysis", "pnl"].includes(this.def.kind) && this.dateMode === "range";
    }
    get previousText() {
        const r = this.previousRange;
        return `${DateTime.fromISO(r.from).toFormat("dd/MM/yyyy", { numberingSystem: "latn" })} – ${DateTime.fromISO(r.to).toFormat("dd/MM/yyyy", { numberingSystem: "latn" })}`;
    }

    async fieldsOf(model) {
        if (!this.fieldsCache[model]) {
            this.fieldsCache[model] = await this.orm.call(model, "fields_get", [], { attributes: ["type", "selection", "relation", "string", "store"] });
        }
        return this.fieldsCache[model];
    }
    dt(iso, end) {
        const d = DateTime.fromISO(iso);
        return (end ? d.endOf("day") : d.startOf("day")).toUTC().toFormat("yyyy-MM-dd HH:mm:ss", { numberingSystem: "latn" });
    }
    dateDomain(field, datetime, range) {
        const r = range || { from: this.state.from, to: this.state.to };
        const v = (iso, end) => (datetime ? this.dt(iso, end) : iso);
        if (this.dateMode === "none" || !field) {
            return [];
        }
        if (this.dateMode === "upto") {
            return [[field, "<=", v(r.to, true)]];
        }
        return [[field, ">=", v(r.from, false)], [field, "<=", v(r.to, true)]];
    }
    async baseDomain(model, range) {
        const d = this.def;
        const fields = await this.fieldsOf(model);
        const domain = [...(d.domain || [])];
        if (fields.company_id) {
            domain.push(["company_id", "=", this.companyId]);
        }
        domain.push(...this.dateDomain(d.dateField, d.datetime, range));
        if (d.partner && this.state.partnerId && fields[d.partner]) {
            domain.push([d.partner, "child_of", this.state.partnerId]);
        }
        if (d.product && this.state.productId && fields[d.product]) {
            domain.push([d.product, "=", this.state.productId]);
        }
        return domain;
    }
    groupLabel(g, gb, fields) {
        const [fname, interval] = gb.split(":");
        const value = g[gb];
        if (interval) {
            const range = g.__range && g.__range[gb];
            if (!range || !range.from) {
                return { label: this.t.undefined, key: "none", sort: "" };
            }
            const d = DateTime.fromISO(range.from.slice(0, 10));
            const label = interval === "month" ? `${this.t.months[d.month - 1]} ${d.year}`
                : interval === "quarter" ? `${this.t.quarters[Math.ceil(d.month / 3) - 1]} ${d.year}`
                : interval === "year" ? String(d.year) : d.toFormat("dd/MM/yyyy", { numberingSystem: "latn" });
            return { label, key: range.from, sort: range.from };
        }
        const f = fields[fname] || {};
        if (Array.isArray(value)) {
            return { label: value[1], key: String(value[0]), id: value[0], sort: value[1] };
        }
        if (value === false || value === null || value === undefined) {
            return { label: this.t.undefined, key: "false", sort: "￿" };
        }
        if (f.type === "selection") {
            const opt = (f.selection || []).find((s) => s[0] === value);
            return { label: opt ? opt[1] : String(value), key: String(value), sort: opt ? opt[1] : String(value) };
        }
        return { label: String(value), key: String(value), sort: String(value) };
    }
    selLabel(fields, fname, value) {
        const opt = ((fields[fname] || {}).selection || []).find((s) => s[0] === value);
        return opt ? opt[1] : value || "";
    }

    openRecord(model, id) {
        if (!model || !id) {
            return;
        }
        this.action.doAction({ type: "ir.actions.act_window", res_model: model, res_id: id, views: [[false, "form"]], target: "current" });
    }
    openList(model, domain, name) {
        this.action.doAction({
            type: "ir.actions.act_window", name: name || this.label(this.def.name), res_model: model,
            views: [[false, "list"], [false, "form"]], domain, target: "current", context: { create: false },
        });
    }

    async reload() {
        this.state.loading = true;
        this.state.error = false;
        try {
            if (!this.companyInfo) {
                const [c] = await this.orm.read("res.company", [this.companyId], ["fiscalyear_last_month", "fiscalyear_last_day"]);
                this.companyInfo = c || {};
            }
            if (this.def.requiresFields && this.def.model) {
                const fields = await this.fieldsOf(this.def.model);
                if (this.def.requiresFields.some((f) => !fields[f])) {
                    this.state.error = this.t.unavailable;
                    this.state.table = null;
                    return;
                }
            }
            this.state.table = this.def.needPartner && !this.state.partnerId
                ? { columns: [], rows: [], totals: null, note: this.t.choosePartner(this.label(this.def.partnerLabel) || this.t.partner) }
                : await this[`build_${this.def.kind}`]();
        } catch (e) {
            this.state.error = (e && e.data && e.data.message) || (e && e.message) || String(e);
            this.state.table = null;
        } finally {
            this.state.loading = false;
        }
    }

    get visibleRows() {
        const out = [];
        const table = this.state.table;
        if (!table) {
            return out;
        }
        const q = this.state.search.trim().toLowerCase();
        const match = (row) => !q || row.cells.some((c) => typeof c !== "function" && c !== null && typeof c !== "object" && String(c).toLowerCase().includes(q))
            || (row.children || []).some(match);
        const walk = (rows) => {
            for (const row of rows) {
                if (!match(row)) {
                    continue;
                }
                out.push(row);
                if (row.expanded && row.children) {
                    walk(row.children);
                }
            }
        };
        walk(table.rows);
        return out;
    }
    get hasExpandable() {
        return this.state.table && this.state.table.rows.some((r) => r.loader || (r.children && r.children.length));
    }
    async toggle(row) {
        if (row.expanded) {
            row.expanded = false;
            return;
        }
        if (!row.children && row.loader) {
            row.loading = true;
            try {
                row.children = await row.loader();
            } finally {
                row.loading = false;
            }
        }
        row.expanded = true;
    }
    async expandAll(open) {
        const rows = this.state.table ? this.state.table.rows : [];
        if (!open) {
            const close = (list) => list.forEach((r) => {
                r.expanded = false;
                close(r.children || []);
            });
            close(rows);
            return;
        }
        await Promise.all(rows.filter((r) => !r.expanded && (r.loader || (r.children && r.children.length))).map((r) => this.toggle(r)));
    }
    cellValue(row, i) {
        const c = row.cells[i];
        if (typeof c === "function") {
            return c();
        }
        if (c && typeof c === "object" && c.input) {
            return this.state.manual[c.input];
        }
        return c;
    }
    fmtCell(type, value) {
        return formatCell(type, value);
    }
    isNum(type) {
        return NUM_TYPES.has(type);
    }

    exportData() {
        const table = this.state.table;
        return {
            columns: table.columns,
            rows: this.visibleRows.map((row) => ({ level: row.level, bold: row.bold, cls: row.cls, values: table.columns.map((c, i) => this.cellValue(row, i)) })),
            totals: table.totals,
        };
    }
    async exportSubtitle() {
        const parts = [this.label(this.props.section.name)];
        if (this.periodText()) {
            parts.push(this.periodText());
        }
        for (const [id, model, label] of [[this.state.partnerId, "res.partner", this.def.partnerLabel ? this.label(this.def.partnerLabel) : this.t.partner], [this.state.productId, "product.product", this.t.product]]) {
            if (id) {
                const [rec] = await this.orm.read(model, [id], ["display_name"]);
                parts.push(`${label} ${rec ? rec.display_name : id}`);
            }
        }
        parts.push(`${this.t.printed} ${DateTime.local().toFormat("dd/MM/yyyy HH:mm", { numberingSystem: "latn" })}`);
        return parts;
    }
    async exportExcel() {
        if (this.state.table) {
            exportTableExcel(this.exportData(), this.label(this.def.name), (await this.exportSubtitle()).join(" | ").replace(/[\u2066\u2069]/g, ""), this.t.total);
        }
    }
    async exportPdf(orientation) {
        if (!this.state.table || this.state.exporting) {
            return;
        }
        this.state.exporting = true;
        try {
            await exportTablePdf(this.orm, this.action, this.exportData(), this.label(this.def.name), await this.exportSubtitle(), this.isArabic, this.t.total, orientation);
        } finally {
            this.state.exporting = false;
        }
    }

    async build_docs() {
        const d = this.def;
        const fields = await this.fieldsOf(d.model);
        const cols = d.columns.filter((c) => (c.related ? fields[c.related[0]] : fields[c.field]));
        const gb = this.state.groupby || "";
        const [gbField] = gb.split(":");
        const names = new Set(["id"]);
        cols.forEach((c) => names.add(c.related ? c.related[0] : c.field));
        if (gbField && fields[gbField]) {
            names.add(gbField);
        }
        if (d.openField) {
            names.add(d.openField);
        }
        const domain = await this.baseDomain(d.model);
        if (d.overdue) {
            domain.push(["invoice_date_due", "<", this.state.to]);
        }
        const recs = await this.orm.searchRead(d.model, domain, [...names], { order: d.order, limit: LIMIT });
        const related = {};
        for (const c of cols.filter((c) => c.related)) {
            const [f, model, rf] = c.related;
            const ids = [...new Set(recs.map((r) => r[f] && r[f][0]).filter(Boolean))];
            const vals = ids.length ? await this.orm.read(model, ids, [rf]) : [];
            related[f + "." + rf] = Object.fromEntries(vals.map((v) => [v.id, v[rf]]));
        }
        const openModel = d.openField ? fields[d.openField].relation : d.model;
        const value = (c, r) => {
            if (c.related) {
                const [f, , rf] = c.related;
                return (r[f] && related[f + "." + rf][r[f][0]]) || "";
            }
            const v = r[c.field];
            if (c.type === "m2o") {
                return v ? v[1] : "";
            }
            if (c.type === "sel") {
                return this.selLabel(fields, c.field, v);
            }
            if (this.isNum(c.type)) {
                return c.abs ? Math.abs(v || 0) : v || 0;
            }
            return v || "";
        };
        const columns = cols.map((c) => ({ label: this.label(c.label), type: c.type === "m2o" || c.type === "sel" ? "text" : c.type }));
        const recRow = (r, level) => ({
            id: `r${r.id}`, level, cells: cols.map((c) => value(c, r)),
            open: () => this.openRecord(openModel, d.openField ? r[d.openField] && r[d.openField][0] : r.id),
        });
        const sum = (rows) => columns.map((c, i) => (this.isNum(c.type) && c.type !== "pct" ? round2(rows.reduce((a, r) => a + (Number(r.cells[i]) || 0), 0)) : ""));
        let rows;
        if (gbField && fields[gbField]) {
            const groups = new Map();
            const interval = gb.split(":")[1];
            for (const r of recs) {
                let key;
                let lbl;
                let sort;
                const v = r[gbField];
                if (interval && v) {
                    const dd = DateTime.fromISO(String(v).replace(" ", "T"), { zone: String(v).length > 10 ? "utc" : "local" }).toLocal();
                    key = sort = `${dd.year}-${String(dd.month).padStart(2, "0")}`;
                    lbl = `${this.t.months[dd.month - 1]} ${dd.year}`;
                } else {
                    const g = this.groupLabel({ [gbField]: v }, gbField, fields);
                    key = g.key;
                    lbl = g.label;
                    sort = g.sort;
                }
                if (!groups.has(key)) {
                    groups.set(key, { key, label: lbl, sort, recs: [] });
                }
                groups.get(key).recs.push(r);
            }
            const list = [...groups.values()].sort((a, b) => (interval ? b.sort.localeCompare(a.sort) : a.sort.localeCompare(b.sort, undefined, { numeric: true })));
            rows = list.map((g) => {
                const children = g.recs.map((r) => recRow(r, 1));
                const cells = sum(children);
                cells[0] = `${g.label} ${this.t.countSuffix(g.recs.length)}`;
                return { id: `g${g.key}`, level: 0, bold: true, cls: "o_ods_rv_group", cells, children, expanded: false };
            });
        } else {
            rows = recs.map((r) => recRow(r, 0));
        }
        const totals = sum(rows.length && rows[0].children ? rows : rows);
        totals[0] = `${this.t.total} ${this.t.countSuffix(recs.length)}`;
        return { columns, rows, totals, note: recs.length >= LIMIT ? this.t.limit(LIMIT) : "" };
    }

    async groupRows(model, domain, gb, measures, level) {
        const fields = await this.fieldsOf(model);
        const res = await readGroup(this.orm, model, domain, measures.map((m) => `${m.field}:sum`), [gb], { lazy: false });
        return res.map((g) => {
            const info = this.groupLabel(g, gb, fields);
            return { info, values: measures.map((m) => round2((g[m.field] || 0) * (m.sign || 1))), domain: g.__domain || domain, level };
        });
    }
    async build_analysis() {
        const d = this.def;
        const fields = await this.fieldsOf(d.model);
        const measures = d.measures.filter((m) => fields[m.field]);
        const gb = this.state.groupby;
        const sub = this.state.sub && this.state.sub !== gb ? this.state.sub : "";
        const domain = await this.baseDomain(d.model);
        const isDate = gb.includes(":");
        const main = measures.findIndex((m) => m.type === "num");
        const mainIndex = main >= 0 ? main : 0;
        let groups = await this.groupRows(d.model, domain, gb, measures, 0);
        if (!d.noSort && !isDate) {
            groups.sort((a, b) => Math.abs(b.values[mainIndex]) - Math.abs(a.values[mainIndex]));
        } else {
            groups.sort((a, b) => String(a.info.sort).localeCompare(String(b.info.sort), undefined, { numeric: true }));
        }
        const compare = this.state.compare && this.canCompare;
        let prev = {};
        if (compare) {
            const pDomain = await this.baseDomain(d.model, this.previousRange);
            const pGroups = await this.groupRows(d.model, pDomain, gb, measures, 0);
            if (isDate) {
                const pr = this.previousRange;
                const months = Math.round(this.fromDate.diff(DateTime.fromISO(pr.from), "months").months);
                const days = Math.round(this.fromDate.diff(DateTime.fromISO(pr.from), "days").days);
                const byDay = gb.endsWith(":day") || gb.endsWith(":week");
                prev = {};
                for (const pg of pGroups) {
                    if (pg.info.sort) {
                        const d = DateTime.fromISO(String(pg.info.sort).slice(0, 10)).plus(byDay ? { days } : { months });
                        const cur = groups.find((g) => String(g.info.sort).slice(0, 10) === d.toISODate());
                        if (cur) {
                            prev[cur.info.key] = pg.values[mainIndex];
                        }
                    }
                }
            } else {
                prev = Object.fromEntries(pGroups.map((g) => [g.info.key, g.values[mainIndex]]));
            }
        }
        const columns = [{ label: this.groupbyOptions.find((o) => o.key === gb)?.label || "", type: "text" },
            ...measures.map((m) => ({ label: this.label(m.label), type: m.type }))];
        if (compare) {
            columns.push({ label: `${this.t.previous} (${this.label(measures[mainIndex].label)})`, type: "num" }, { label: this.t.change, type: "pct" });
        }
        const change = (cur, old) => (old ? round2(((cur - old) / Math.abs(old)) * 100) : "");
        const makeRow = (g, children, parentId = "") => {
            const cells = [g.info.label, ...g.values];
            if (compare) {
                const old = g.level === 0 ? prev[g.info.key] || 0 : "";
                cells.push(old, g.level === 0 ? change(g.values[mainIndex], old) : "");
            }
            const row = {
                id: `${parentId}/${g.info.key}`, level: g.level, cells,
                open: () => this.openList(d.model, g.domain, `${this.label(d.name)} — ${g.info.label}`),
            };
            if (children) {
                row.loader = async () => {
                    const subGroups = await this.groupRows(d.model, g.domain, sub, measures, 1);
                    subGroups.sort((a, b) => (sub.includes(":") ? String(a.info.sort).localeCompare(String(b.info.sort)) : Math.abs(b.values[mainIndex]) - Math.abs(a.values[mainIndex])));
                    return subGroups.map((sg) => makeRow(sg, false, row.id));
                };
            }
            return row;
        };
        const rows = groups.map((g) => makeRow(g, !!sub));
        const totals = [this.t.total, ...measures.map((m, i) => round2(groups.reduce((a, g) => a + g.values[i], 0)))];
        if (compare) {
            const oldTotal = round2(Object.values(prev).reduce((a, v) => a + v, 0));
            totals.push(oldTotal, change(totals[mainIndex + 1], oldTotal));
        }
        return { columns, rows, totals };
    }

    async build_zatca() {
        const tagInfo = await loadVatTags(this.orm);
        this.tagInfo = tagInfo;
        if (!hasVat(tagInfo)) {
            return { columns: [], rows: [], totals: null, note: this.t.zatca.noTags };
        }
        const data = {};
        const domain = [["company_id", "=", this.companyId], ...this.dateDomain("date", false)];
        await readVat(this.orm, tagInfo, domain, [], (g, line, key, value) => {
            const l = (data[line] = data[line] || { base: 0, baseR: 0, tax: 0, taxR: 0 });
            l[key] += value;
        });
        const line = (n) => {
            const l = data[n] || { base: 0, baseR: 0, tax: 0, taxR: 0 };
            return { amount: round2(l.base), adjust: round2(l.baseR), vat: round2(l.tax + l.taxR) };
        };
        const sumLines = (ns) => ns.map(line).reduce((a, l) => ({ amount: a.amount + l.amount, adjust: a.adjust + l.adjust, vat: a.vat + l.vat }), { amount: 0, adjust: 0, vat: 0 });
        const t = this.t.zatca;
        const name = (n) => `${n}. ${ZATCA_LINES[n][this.isArabic ? 0 : 1]}`;
        const drill = (ns, column, n) => () => this.openZatca(ns, column, name(n));
        const rows = [];
        const add = (n, l, ns, opts = {}) => rows.push({
            id: `z${n}`, level: 0, bold: !!opts.bold, cls: opts.cls || "",
            cells: [name(n), round2(l.amount), round2(l.adjust), round2(l.vat)],
            cellOpen: ns ? [null, drill(ns, "amount", n), drill(ns, "adjust", n), drill(ns, "vat", n)] : null,
        });
        SALES.forEach((n) => add(n, line(n), [n]));
        const sales = sumLines(SALES);
        add(6, sales, SALES, { bold: true, cls: "o_ods_rv_subtotal" });
        PURCHASES.forEach((n) => add(n, line(n), [n]));
        const purchases = sumLines(PURCHASES);
        add(12, purchases, PURCHASES, { bold: true, cls: "o_ods_rv_subtotal" });
        const due = round2(sales.vat - purchases.vat);
        rows.push({ id: "z13", level: 0, bold: true, cls: "o_ods_rv_subtotal", cells: [name(13), "", "", due] });
        rows.push({ id: "z14", level: 0, cells: [name(14), "", "", { input: "c14" }] });
        rows.push({ id: "z15", level: 0, cells: [name(15), "", "", { input: "c15" }] });
        rows.push({ id: "z16", level: 0, bold: true, cls: "o_ods_rv_total", cells: [name(16), "", "", () => round2(due + (this.state.manual.c14 || 0) - (this.state.manual.c15 || 0))] });
        return { columns: [{ label: t.line, type: "text" }, { label: t.amount, type: "num" }, { label: t.adjust, type: "num" }, { label: t.vat, type: "num" }], rows, totals: null, note: t.manual };
    }
    openZatca(lines, column, label) {
        const kind = column === "vat" ? "tax" : "base";
        const items = vatItemsDomain(this.tagInfo, lines, kind);
        if (!items) {
            return;
        }
        const domain = [["company_id", "=", this.companyId], ["parent_state", "=", "posted"], ...this.dateDomain("date", false), ...items];
        if (column === "amount") {
            domain.push(["move_id.move_type", "not in", REFUND_TYPES]);
        } else if (column === "adjust") {
            domain.push(["move_id.move_type", "in", REFUND_TYPES]);
        }
        this.openList("account.move.line", domain, label);
    }

    amlBase(accountTypes, extraDomain) {
        const domain = [["company_id", "=", this.companyId], ["parent_state", "=", "posted"], ...(extraDomain || [])];
        if (accountTypes) {
            domain.push(["account_id.account_type", "in", accountTypes]);
        }
        if (this.state.partnerId && this.def.partner) {
            domain.push(["partner_id", "child_of", this.state.partnerId]);
        }
        return domain;
    }
    openingDomain() {
        const fy = this.fiscalYearStart(this.state.from);
        return ["&", ["date", "<", this.state.from], "|", ["account_id.include_initial_balance", "=", true], ["date", ">=", fy]];
    }
    async ledgerLines(domain, opening, sign, level, groupField, withDue) {
        const lines = await this.orm.searchRead("account.move.line", [...domain, ["date", ">=", this.state.from], ["date", "<=", this.state.to]],
            ["date", "move_name", "name", "ref", "partner_id", "account_id", "debit", "credit", "balance", "move_id", "date_maturity"],
            { order: "date, move_name, id", limit: LINES_LIMIT });
        let run = opening;
        return lines.map((l) => {
            run = round2(run + l.balance * sign);
            const other = groupField === "partner_id" ? l.account_id : l.partner_id;
            const text = [l.move_name, l.name && l.name !== l.move_name ? l.name : l.ref].filter(Boolean).join(" — ");
            return {
                id: `l${l.id}`, level, cells: [text, l.date, other ? other[1] : "", withDue ? l.date_maturity || "" : "", l.debit, l.credit, run],
                open: () => this.openRecord("account.move", l.move_id && l.move_id[0]),
            };
        });
    }
    async build_ledger(def) {
        const d = def || this.def;
        const g = d.groupField || "account_id";
        const sign = d.invert ? -1 : 1;
        const base = this.amlBase(d.accountTypes, d.amlDomain);
        const fields = await this.fieldsOf("account.move.line");
        const [opening, period] = await Promise.all([
            readGroup(this.orm, "account.move.line", [...base, ...this.openingDomain()], ["balance:sum"], [g], { lazy: false }),
            readGroup(this.orm, "account.move.line", [...base, ["date", ">=", this.state.from], ["date", "<=", this.state.to]], ["debit:sum", "credit:sum", "balance:sum"], [g], { lazy: false }),
        ]);
        const map = new Map();
        const get = (grp) => {
            const info = this.groupLabel(grp, g, fields);
            if (!map.has(info.key)) {
                map.set(info.key, { info, id: grp[g] ? grp[g][0] : false, opening: 0, debit: 0, credit: 0, balance: 0 });
            }
            return map.get(info.key);
        };
        opening.forEach((grp) => (get(grp).opening += grp.balance || 0));
        period.forEach((grp) => {
            const e = get(grp);
            e.debit += grp.debit || 0;
            e.credit += grp.credit || 0;
            e.balance += grp.balance || 0;
        });
        const entries = [...map.values()].filter((e) => round2(e.opening) || round2(e.debit) || round2(e.credit))
            .sort((a, b) => String(a.info.sort).localeCompare(String(b.info.sort), undefined, { numeric: true }));
        const rows = entries.map((e) => {
            const open = round2(e.opening * sign);
            return {
                id: `a${e.info.key}`, level: 0, bold: true, cls: "o_ods_rv_group",
                cells: [e.info.label, "", "", open, round2(e.debit), round2(e.credit), round2(open + e.balance * sign)],
                loader: () => this.ledgerLines([...base, [g, "=", e.id]], open, sign, 1, g),
            };
        });
        const sum = (i) => round2(rows.reduce((a, r) => a + r.cells[i], 0));
        const t = this.t;
        return {
            columns: [
                { label: g === "partner_id" ? t.partner : t.account, type: "text" }, { label: t.date, type: "date" },
                { label: g === "partner_id" ? t.account : t.partner, type: "text" }, { label: t.opening, type: "num" },
                { label: t.debit, type: "num" }, { label: t.credit, type: "num" }, { label: t.balance, type: "num" },
            ],
            rows, totals: [t.total, "", "", sum(3), sum(4), sum(5), sum(6)],
        };
    }

    async build_statement() {
        const d = this.def;
        if (!this.state.partnerId) {
            const ledger = await this.build_ledger({ ...d, groupField: "partner_id", accountTypes: [d.accountType], invert: d.accountType === "liability_payable" });
            ledger.columns[0].label = this.label(d.partnerLabel);
            return ledger;
        }
        const sign = d.accountType === "liability_payable" ? -1 : 1;
        const base = this.amlBase([d.accountType]);
        const [op] = await readGroup(this.orm, "account.move.line", [...base, ["date", "<", this.state.from]], ["balance:sum"], [], { lazy: false });
        const opening = round2(((op && op.balance) || 0) * sign);
        const lines = await this.ledgerLines(base, opening, sign, 0, "partner_id", true);
        const t = this.t;
        const rows = [{ id: "opening", level: 0, bold: true, cls: "o_ods_rv_group", cells: [t.opening, this.state.from, "", "", "", "", opening] }, ...lines];
        const debit = round2(lines.reduce((a, r) => a + r.cells[4], 0));
        const credit = round2(lines.reduce((a, r) => a + r.cells[5], 0));
        const closing = lines.length ? lines[lines.length - 1].cells[6] : opening;
        return {
            columns: [{ label: t.document, type: "text" }, { label: t.date, type: "date" }, { label: t.account, type: "text" }, { label: t.due, type: "date" },
                { label: t.debit, type: "num" }, { label: t.credit, type: "num" }, { label: t.balance, type: "num" }],
            rows, totals: [t.closing, "", "", "", debit, credit, closing],
        };
    }

    async build_aged() {
        const d = this.def;
        const sign = d.accountType === "liability_payable" ? -1 : 1;
        const asOf = this.toDate;
        const domain = [...this.amlBase([d.accountType]), ["amount_residual", "!=", 0], ["date", "<=", this.state.to]];
        const lines = await this.orm.searchRead("account.move.line", domain,
            ["partner_id", "move_name", "date", "date_maturity", "amount_residual", "move_id"], { order: "date, id", limit: LIMIT });
        const bucket = (l) => {
            const due = DateTime.fromISO(l.date_maturity || l.date);
            const days = Math.floor(asOf.diff(due, "days").days);
            return days <= 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : days <= 90 ? 3 : days <= 120 ? 4 : 5;
        };
        const partners = new Map();
        for (const l of lines) {
            const key = l.partner_id ? l.partner_id[0] : 0;
            if (!partners.has(key)) {
                partners.set(key, { label: l.partner_id ? l.partner_id[1] : this.t.undefined, lines: [] });
            }
            const cells = [`${l.move_name}`, l.date, l.date_maturity || l.date, 0, 0, 0, 0, 0, 0, 0];
            const amount = round2(l.amount_residual * sign);
            cells[3 + bucket(l)] = amount;
            cells[9] = amount;
            partners.get(key).lines.push({ id: `l${l.id}`, level: 1, cells: cells.map((c, i) => (i >= 3 && c === 0 ? "" : c)), open: () => this.openRecord("account.move", l.move_id[0]) });
        }
        const rows = [...partners.values()].sort((a, b) => a.label.localeCompare(b.label)).map((p, idx) => {
            const cells = [p.label, "", ""];
            for (let i = 3; i < 10; i++) {
                cells.push(round2(p.lines.reduce((a, r) => a + (Number(r.cells[i]) || 0), 0)));
            }
            return { id: `p${idx}`, level: 0, bold: true, cls: "o_ods_rv_group", cells, children: p.lines, expanded: false };
        });
        const totals = [this.t.total, "", ""];
        for (let i = 3; i < 10; i++) {
            totals.push(round2(rows.reduce((a, r) => a + r.cells[i], 0)));
        }
        const t = this.t;
        return {
            columns: [{ label: this.label(d.partnerLabel), type: "text" }, { label: t.date, type: "date" }, { label: t.due, type: "date" },
                ...t.aged.map((a) => ({ label: a, type: "num" })), { label: t.total, type: "num" }],
            rows, totals, note: t.agedNote,
        };
    }

    async build_collections() {
        const domain = [["company_id", "=", this.companyId], ["max_date", ">=", this.state.from], ["max_date", "<=", this.state.to],
            ["debit_move_id.move_id.move_type", "=", "out_invoice"], ["credit_move_id.move_id.origin_payment_id", "!=", false]];
        if (this.state.partnerId) {
            domain.push(["debit_move_id.partner_id", "child_of", this.state.partnerId]);
        }
        for (const cond of this.def.domain || []) {
            if (Array.isArray(cond) && cond[0] === "invoice_user_id") {
                domain.push(["debit_move_id.move_id.invoice_user_id", cond[1], cond[2]]);
            }
        }
        const partials = await this.orm.searchRead("account.partial.reconcile", domain, ["amount", "max_date", "debit_move_id", "credit_move_id"], { order: "max_date, id", limit: LIMIT });
        const amlIds = [...new Set(partials.flatMap((p) => [p.debit_move_id[0], p.credit_move_id[0]]))];
        const amls = amlIds.length ? await this.orm.read("account.move.line", amlIds, ["move_id", "partner_id"]) : [];
        const amlMap = Object.fromEntries(amls.map((a) => [a.id, a]));
        const invIds = [...new Set(partials.map((p) => amlMap[p.debit_move_id[0]].move_id[0]))];
        const invs = invIds.length ? await this.orm.read("account.move", invIds, ["name", "invoice_user_id", "partner_id"]) : [];
        const invMap = Object.fromEntries(invs.map((i) => [i.id, i]));
        const people = new Map();
        for (const p of partials) {
            const inv = invMap[amlMap[p.debit_move_id[0]].move_id[0]];
            const pay = amlMap[p.credit_move_id[0]].move_id;
            const key = inv.invoice_user_id ? inv.invoice_user_id[0] : 0;
            if (!people.has(key)) {
                people.set(key, { label: inv.invoice_user_id ? inv.invoice_user_id[1] : this.t.undefined, lines: [] });
            }
            people.get(key).lines.push({
                id: `c${p.id}`, level: 1, cells: [inv.name, p.max_date, inv.partner_id ? inv.partner_id[1] : "", pay[1], round2(p.amount)],
                cellOpen: [() => this.openRecord("account.move", inv.id), null, null, () => this.openRecord("account.move", pay[0]), null],
            });
        }
        const t = this.t.collections;
        const rows = [...people.values()].sort((a, b) => a.label.localeCompare(b.label)).map((p, i) => ({
            id: `s${i}`, level: 0, bold: true, cls: "o_ods_rv_group",
            cells: [p.label, "", t.count(p.lines.length), "", round2(p.lines.reduce((a, l) => a + l.cells[4], 0))],
            children: p.lines, expanded: false,
        }));
        return {
            columns: [{ label: t.person, type: "text" }, { label: this.t.date, type: "date" }, { label: t.customer, type: "text" }, { label: t.payment, type: "text" }, { label: t.amount, type: "num" }],
            rows, totals: [this.t.total, "", "", "", round2(rows.reduce((a, r) => a + r.cells[4], 0))],
        };
    }

    async build_trial() {
        const base = this.amlBase(null);
        const fy = this.fiscalYearStart(this.state.from);
        const fields = await this.fieldsOf("account.move.line");
        const [opening, period, undistributed] = await Promise.all([
            readGroup(this.orm, "account.move.line", [...base, ...this.openingDomain()], ["balance:sum"], ["account_id"], { lazy: false }),
            readGroup(this.orm, "account.move.line", [...base, ["date", ">=", this.state.from], ["date", "<=", this.state.to]], ["debit:sum", "credit:sum", "balance:sum"], ["account_id"], { lazy: false }),
            readGroup(this.orm, "account.move.line", [...base, ["date", "<", fy], ["account_id.include_initial_balance", "=", false]], ["balance:sum"], [], { lazy: false }),
        ]);
        const map = new Map();
        const get = (grp) => {
            const info = this.groupLabel(grp, "account_id", fields);
            if (!map.has(info.key)) {
                map.set(info.key, { info, id: grp.account_id && grp.account_id[0], opening: 0, debit: 0, credit: 0, balance: 0 });
            }
            return map.get(info.key);
        };
        opening.forEach((g) => (get(g).opening += g.balance || 0));
        period.forEach((g) => Object.assign(get(g), { debit: g.debit || 0, credit: g.credit || 0, balance: g.balance || 0 }));
        const split = (v) => [v > 0 ? round2(v) : 0, v < 0 ? round2(-v) : 0];
        const rows = [...map.values()].filter((e) => round2(e.opening) || round2(e.debit) || round2(e.credit))
            .sort((a, b) => String(a.info.sort).localeCompare(String(b.info.sort), undefined, { numeric: true }))
            .map((e) => ({
                id: `t${e.info.key}`, level: 0,
                cells: [e.info.label, ...split(e.opening), round2(e.debit), round2(e.credit), ...split(e.opening + e.balance)],
                open: () => this.openList("account.move.line", [...base, ["account_id", "=", e.id], ["date", "<=", this.state.to]], e.info.label),
            }));
        const und = round2((undistributed[0] && undistributed[0].balance) || 0);
        if (und) {
            rows.push({ id: "und", level: 0, cls: "o_ods_rv_muted", cells: [this.t.undistributed, ...split(und), 0, 0, ...split(und)] });
        }
        const t = this.t;
        const totals = [t.total];
        for (let i = 1; i <= 6; i++) {
            totals.push(round2(rows.reduce((a, r) => a + r.cells[i], 0)));
        }
        return {
            columns: [{ label: t.account, type: "text" }, { label: t.openingDebit, type: "num" }, { label: t.openingCredit, type: "num" },
                { label: t.periodDebit, type: "num" }, { label: t.periodCredit, type: "num" }, { label: t.closingDebit, type: "num" }, { label: t.closingCredit, type: "num" }],
            rows, totals,
        };
    }

    async accountsByType() {
        if (!this.accountTypes) {
            const accounts = await this.orm.searchRead("account.account", [], ["account_type"], { context: { active_test: false } });
            this.accountTypes = Object.fromEntries(accounts.map((a) => [a.id, a.account_type]));
        }
        return this.accountTypes;
    }
    async balancesByAccount(domain) {
        const fields = await this.fieldsOf("account.move.line");
        const groups = await readGroup(this.orm, "account.move.line", domain, ["balance:sum"], ["account_id"], { lazy: false });
        return groups.map((g) => ({ id: g.account_id && g.account_id[0], info: this.groupLabel(g, "account_id", fields), balance: g.balance || 0, domain: g.__domain }));
    }
    async build_pnl() {
        const types = await this.accountsByType();
        const base = [...this.amlBase(PNL_TYPES)];
        const cur = await this.balancesByAccount([...base, ["date", ">=", this.state.from], ["date", "<=", this.state.to]]);
        const compare = this.state.compare;
        let prev = {};
        if (compare) {
            const r = this.previousRange;
            const p = await this.balancesByAccount([...base, ["date", ">=", r.from], ["date", "<=", r.to]]);
            prev = Object.fromEntries(p.map((a) => [a.id, a.balance]));
            p.filter((a) => !cur.some((c) => c.id === a.id)).forEach((a) => cur.push({ ...a, balance: 0 }));
        }
        const t = this.t.pnl;
        const change = (c, o) => (o ? round2(((c - o) / Math.abs(o)) * 100) : "");
        const section = (key, label, accTypes, sign) => {
            const accs = cur.filter((a) => accTypes.includes(types[a.id])).sort((a, b) => String(a.info.sort).localeCompare(String(b.info.sort), undefined, { numeric: true }));
            const children = accs.map((a) => {
                const value = round2(a.balance * sign);
                const old = round2((prev[a.id] || 0) * sign);
                return {
                    id: `p${a.id}`, level: 1, cells: [a.info.label, value, ...(compare ? [old, change(value, old)] : [])],
                    open: () => this.openList("account.move.line", a.domain, a.info.label),
                };
            });
            const total = round2(children.reduce((s, r) => s + r.cells[1], 0));
            const old = round2(children.reduce((s, r) => s + (compare ? r.cells[2] : 0), 0));
            return { total, old, row: { id: key, level: 0, bold: true, cls: "o_ods_rv_group", cells: [label, total, ...(compare ? [old, change(total, old)] : [])], children, expanded: true } };
        };
        const income = section("income", t.income, ["income"], -1);
        const cost = section("cost", t.cost, ["expense_direct_cost"], 1);
        const other = section("other", t.otherIncome, ["income_other"], -1);
        const expenses = section("expenses", t.expenses, ["expense"], 1);
        const dep = section("dep", t.depreciation, ["expense_depreciation"], 1);
        const result = (id, label, v, o) => ({ id, level: 0, bold: true, cls: "o_ods_rv_total", cells: [label, round2(v), ...(compare ? [round2(o), change(v, o)] : [])] });
        const gross = income.total - cost.total;
        const grossOld = income.old - cost.old;
        const net = gross + other.total - expenses.total - dep.total;
        const netOld = grossOld + other.old - expenses.old - dep.old;
        const rows = [income.row, cost.row, result("gross", t.gross, gross, grossOld), other.row, expenses.row, dep.row, result("net", t.net, net, netOld)];
        const columns = [{ label: t.item, type: "text" }, { label: `${t.amount} (${this.periodText()})`, type: "num" }];
        if (compare) {
            columns.push({ label: this.t.previous, type: "num" }, { label: this.t.change, type: "pct" });
        }
        return { columns, rows, totals: null };
    }

    async build_balance() {
        const types = await this.accountsByType();
        const base = this.amlBase(null);
        const asOf = this.state.to;
        const fy = this.fiscalYearStart(asOf);
        const accs = await this.balancesByAccount([...base, ["date", "<=", asOf], ["account_id.account_type", "not in", [...PNL_TYPES, "off_balance"]]]);
        const [curEarn, prevEarn] = await Promise.all([
            readGroup(this.orm, "account.move.line", [...this.amlBase(PNL_TYPES), ["date", ">=", fy], ["date", "<=", asOf]], ["balance:sum"], [], { lazy: false }),
            readGroup(this.orm, "account.move.line", [...this.amlBase(PNL_TYPES), ["date", "<", fy]], ["balance:sum"], [], { lazy: false }),
        ]);
        const t = this.t.bs;
        const accRows = (accTypes, sign, level) => accs.filter((a) => accTypes.includes(types[a.id]) && round2(a.balance))
            .sort((a, b) => String(a.info.sort).localeCompare(String(b.info.sort), undefined, { numeric: true }))
            .map((a) => ({ id: `b${a.id}`, level, cells: [a.info.label, round2(a.balance * sign)], open: () => this.openList("account.move.line", a.domain, a.info.label) }));
        const group = (id, label, children, level, cls) => ({
            id, level, bold: true, cls: cls || "o_ods_rv_group", children, expanded: true,
            cells: [label, round2(children.reduce((s, r) => s + r.cells[1], 0))],
        });
        const assets = group("assets", t.assets, [
            group("ca", t.currentAssets, accRows(["asset_receivable", "asset_cash", "asset_current", "asset_prepayments"], 1, 2), 1, "o_ods_rv_subgroup"),
            group("fa", t.fixedAssets, accRows(["asset_fixed"], 1, 2), 1, "o_ods_rv_subgroup"),
            group("nca", t.nonCurrentAssets, accRows(["asset_non_current"], 1, 2), 1, "o_ods_rv_subgroup"),
        ], 0);
        const liabilities = group("liab", t.liabilities, [
            group("cl", t.currentLiabilities, accRows(["liability_payable", "liability_credit_card", "liability_current"], -1, 2), 1, "o_ods_rv_subgroup"),
            group("ncl", t.nonCurrentLiabilities, accRows(["liability_non_current"], -1, 2), 1, "o_ods_rv_subgroup"),
        ], 0);
        const unaffected = accs.filter((a) => types[a.id] === "equity_unaffected").reduce((s, a) => s + a.balance, 0);
        const equityChildren = [
            ...accRows(["equity"], -1, 1),
            { id: "cur_earn", level: 1, cells: [t.currentEarnings, round2(-((curEarn[0] && curEarn[0].balance) || 0))] },
            { id: "prev_earn", level: 1, cells: [t.previousEarnings, round2(-((prevEarn[0] && prevEarn[0].balance) || 0) - unaffected)] },
        ];
        const equity = group("equity", t.equity, equityChildren, 0);
        const le = round2(liabilities.cells[1] + equity.cells[1]);
        const rows = [assets, liabilities, equity, { id: "le", level: 0, bold: true, cls: "o_ods_rv_total", cells: [t.totalLE, le] }];
        return { columns: [{ label: t.item, type: "text" }, { label: `${t.amount} (${this.periodText()})`, type: "num" }], rows, totals: null };
    }

    async build_cashflow() {
        const t = this.t.cf;
        const base = this.amlBase(null);
        const period = [["date", ">=", this.state.from], ["date", "<=", this.state.to]];
        const [openG, closeG, moves, accounts, tags] = await Promise.all([
            readGroup(this.orm, "account.move.line", [...base, ...CASH_DOMAIN, ["date", "<", this.state.from]], ["balance:sum"], [], { lazy: false }),
            readGroup(this.orm, "account.move.line", [...base, ...CASH_DOMAIN, ["date", "<=", this.state.to]], ["balance:sum"], [], { lazy: false }),
            readGroup(this.orm, "account.move.line", [...base, ...CASH_DOMAIN, ...period], ["balance:sum"], ["move_id"], { lazy: false }),
            this.orm.searchRead("account.account", [], ["account_type", "tag_ids"], { context: { active_test: false } }),
            this.orm.searchRead("account.account.tag", [["applicability", "=", "accounts"]], ["name"], { context: { lang: "en_US", active_test: false } }),
        ]);
        const moveIds = moves.map((g) => g.move_id && g.move_id[0]).filter(Boolean);
        const tagKind = {};
        for (const tag of tags) {
            const n = (tag.name || "").toLowerCase();
            tagKind[tag.id] = n.startsWith("operating") ? "operating" : n.startsWith("investing") ? "investing" : n.startsWith("financing") ? "financing" : false;
        }
        const kindOf = {};
        for (const a of accounts) {
            const byTag = (a.tag_ids || []).map((id) => tagKind[id]).find(Boolean);
            kindOf[a.id] = byTag || (CF_INVESTING.includes(a.account_type) ? "investing" : CF_FINANCING.includes(a.account_type) ? "financing" : "operating");
        }
        const counterDomain = [...base, ["move_id", "in", moveIds], "!", ...CASH_DOMAIN];
        const counter = moveIds.length ? await this.balancesByAccount(counterDomain) : [];
        if (this.def.monthly) {
            return this.cashflowMonthly(t, base, counter, counterDomain, kindOf, openG);
        }
        const groups = { operating: [], investing: [], financing: [] };
        for (const a of counter) {
            const value = round2(-a.balance);
            if (value) {
                groups[kindOf[a.id] || "operating"].push({
                    id: `c${a.id}`, level: 1, sort: a.info.sort, cells: [a.info.label, value],
                    open: () => this.openList("account.move.line", [...counterDomain, ["account_id", "=", a.id]], a.info.label),
                    loader: () => this.cashflowEntries([...counterDomain, ["account_id", "=", a.id]], `c${a.id}`),
                });
            }
        }
        const group = (key) => {
            const children = groups[key].sort((a, b) => String(a.sort).localeCompare(String(b.sort), undefined, { numeric: true }));
            return { id: key, level: 0, bold: true, cls: "o_ods_rv_group", expanded: true, children, cells: [t[key], round2(children.reduce((x, r) => x + r.cells[1], 0))] };
        };
        const rows = [group("operating"), group("investing"), group("financing")];
        const net = round2(rows.reduce((x, r) => x + r.cells[1], 0));
        const opening = round2((openG[0] && openG[0].balance) || 0);
        const closing = round2((closeG[0] && closeG[0].balance) || 0);
        rows.push(
            { id: "net", level: 0, bold: true, cls: "o_ods_rv_subtotal", cells: [t.net, net] },
            { id: "opening", level: 0, cells: [t.opening, opening], open: () => this.openList("account.move.line", [...base, ...CASH_DOMAIN, ["date", "<", this.state.from]], t.opening) },
            { id: "closing", level: 0, bold: true, cls: "o_ods_rv_total", cells: [t.closing, closing], open: () => this.openList("account.move.line", [...base, ...CASH_DOMAIN, ["date", "<=", this.state.to]], t.closing) },
        );
        return { columns: [{ label: t.item, type: "text" }, { label: `${t.amount} (${this.periodText()})`, type: "num" }], rows, totals: null, note: t.note };
    }

    async cashflowEntries(domain, parentId) {
        const moves = await readGroup(this.orm, "account.move.line", domain, ["balance:sum"], ["move_id"], { lazy: false });
        return moves.filter((g) => g.move_id && round2(g.balance || 0)).map((g) => ({
            id: `${parentId}m${g.move_id[0]}`, level: 2, cells: [g.move_id[1], round2(-(g.balance || 0))],
            open: () => this.openRecord("account.move", g.move_id[0]),
            loader: async () => {
                const lines = await this.orm.searchRead("account.move.line", [...domain, ["move_id", "=", g.move_id[0]]],
                    ["name", "partner_id", "date", "balance"], { order: "date, id" });
                return lines.map((l) => ({
                    id: `${parentId}l${l.id}`, level: 3,
                    cells: [[formatCell("date", l.date), l.partner_id && l.partner_id[1], l.name].filter(Boolean).join(" · "), round2(-(l.balance || 0))],
                    open: () => this.openRecord("account.move", g.move_id[0]),
                }));
            },
        }));
    }

    async cashflowMonthly(t, base, counter, counterDomain, kindOf, openG) {
        const first = DateTime.fromISO(this.state.from).startOf("month");
        const last = DateTime.fromISO(this.state.to).startOf("month");
        const months = [];
        for (let m = first; m <= last && months.length < 36; m = m.plus({ months: 1 })) {
            months.push(m.toISODate());
        }
        const n = months.length;
        const data = counter.length ? await readGroup(this.orm, "account.move.line", counterDomain, ["balance:sum"], ["account_id", "date:month"], { lazy: false }) : [];
        const byAcc = {};
        for (const g of data) {
            const range = g.__range && g.__range["date:month"];
            const id = g.account_id && g.account_id[0];
            if (!range || !range.from || !id) {
                continue;
            }
            const i = months.indexOf(DateTime.fromISO(range.from).startOf("month").toISODate());
            if (i < 0) {
                continue;
            }
            (byAcc[id] = byAcc[id] || new Array(n).fill(0))[i] += -(g.balance || 0);
        }
        const sum = (rows, i) => round2(rows.reduce((x, r) => x + r.cells[i], 0));
        const groups = { operating: [], investing: [], financing: [] };
        for (const a of counter) {
            const vals = (byAcc[a.id] || new Array(n).fill(0)).map(round2);
            const total = round2(vals.reduce((x, v) => x + v, 0));
            if (total || vals.some(Boolean)) {
                groups[kindOf[a.id] || "operating"].push({ id: `c${a.id}`, level: 1, sort: a.info.sort, cells: [a.info.label, ...vals, total],
                    open: () => this.openList("account.move.line", [...counterDomain, ["account_id", "=", a.id]], a.info.label) });
            }
        }
        const group = (key) => {
            const children = groups[key].sort((a, b) => String(a.sort).localeCompare(String(b.sort), undefined, { numeric: true }));
            const cells = [t[key]];
            for (let i = 1; i <= n + 1; i++) {
                cells.push(sum(children, i));
            }
            return { id: key, level: 0, bold: true, cls: "o_ods_rv_group", expanded: true, children, cells };
        };
        const rows = [group("operating"), group("investing"), group("financing")];
        const net = [t.net];
        for (let i = 1; i <= n + 1; i++) {
            net.push(sum(rows, i));
        }
        const opening = [t.opening];
        const closing = [t.closing];
        let cash = round2((openG[0] && openG[0].balance) || 0);
        for (let i = 1; i <= n; i++) {
            opening.push(cash);
            cash = round2(cash + net[i]);
            closing.push(cash);
        }
        opening.push(opening[1]);
        closing.push(cash);
        rows.push({ id: "net", level: 0, bold: true, cls: "o_ods_rv_subtotal", cells: net },
            { id: "opening", level: 0, cells: opening }, { id: "closing", level: 0, bold: true, cls: "o_ods_rv_total", cells: closing });
        const mlabel = (iso) => DateTime.fromISO(iso).setLocale(this.isArabic ? "ar" : "en").toFormat("MMM yyyy", { numberingSystem: "latn" });
        return {
            columns: [{ label: t.item, type: "text" }, ...months.map((m) => ({ label: mlabel(m), type: "num" })), { label: t.total, type: "num" }],
            rows, totals: null, note: t.note,
        };
    }

    async build_equity() {
        const t = this.t.eq;
        const fields = await this.fieldsOf("account.move.line");
        const period = [["date", ">=", this.state.from], ["date", "<=", this.state.to]];
        const before = [["date", "<", this.state.from]];
        const eq = this.amlBase(["equity"]);
        const unaff = this.amlBase(["equity_unaffected"]);
        const pnl = this.amlBase(PNL_TYPES);
        const one = async (domain, f) => {
            const [g] = await readGroup(this.orm, "account.move.line", domain, f, [], { lazy: false });
            return g || {};
        };
        const [eqOpen, eqPeriod, pnlBefore, pnlPeriod, unaffBefore, unaffPeriod] = await Promise.all([
            readGroup(this.orm, "account.move.line", [...eq, ...before], ["balance:sum"], ["account_id"], { lazy: false }),
            readGroup(this.orm, "account.move.line", [...eq, ...period], ["debit:sum", "credit:sum"], ["account_id"], { lazy: false }),
            one([...pnl, ...before], ["balance:sum"]),
            one([...pnl, ...period], ["balance:sum"]),
            one([...unaff, ...before], ["balance:sum"]),
            one([...unaff, ...period], ["debit:sum", "credit:sum"]),
        ]);
        const map = new Map();
        const get = (g) => {
            const info = this.groupLabel(g, "account_id", fields);
            if (!map.has(info.key)) {
                map.set(info.key, { info, id: g.account_id && g.account_id[0], opening: 0, debit: 0, credit: 0 });
            }
            return map.get(info.key);
        };
        eqOpen.forEach((g) => (get(g).opening += -(g.balance || 0)));
        eqPeriod.forEach((g) => Object.assign(get(g), { debit: g.debit || 0, credit: g.credit || 0 }));
        const row = (id, label, opening, profit, inc, dec, open) => ({
            id, level: 0, cells: [label, round2(opening), round2(profit), round2(inc), round2(dec), round2(opening + profit + inc - dec)], open,
        });
        const rows = [...map.values()].filter((e) => round2(e.opening) || round2(e.debit) || round2(e.credit))
            .sort((a, b) => String(a.info.sort).localeCompare(String(b.info.sort), undefined, { numeric: true }))
            .map((e) => row(`e${e.info.key}`, e.info.label, e.opening, 0, e.credit, e.debit,
                () => this.openList("account.move.line", [...eq, ["account_id", "=", e.id], ["date", "<=", this.state.to]], e.info.label)));
        rows.push(row("earnings", t.earnings, -(pnlBefore.balance || 0) - (unaffBefore.balance || 0), -(pnlPeriod.balance || 0),
            unaffPeriod.credit || 0, unaffPeriod.debit || 0));
        const totals = [t.total];
        for (let i = 1; i <= 5; i++) {
            totals.push(round2(rows.reduce((x, r) => x + r.cells[i], 0)));
        }
        return {
            columns: [{ label: t.item, type: "text" }, { label: t.opening, type: "num" }, { label: t.profit, type: "num" },
                { label: t.increase, type: "num" }, { label: t.decrease, type: "num" }, { label: t.closing, type: "num" }],
            rows, totals, note: t.note,
        };
    }

    async build_vat_summary() {
        const t = this.t.vs;
        const tagInfo = await loadVatTags(this.orm);
        this.tagInfo = tagInfo;
        if (!hasVat(tagInfo)) {
            return { columns: [], rows: [], totals: null, note: this.t.zatca.noTags };
        }
        const qStart = (d) => d.startOf("quarter");
        const first = qStart(DateTime.fromISO(this.state.from));
        const last = qStart(DateTime.fromISO(this.state.to));
        const domain = [["company_id", "=", this.companyId], ["date", ">=", first.toISODate()], ["date", "<=", last.endOf("quarter").toISODate()]];
        const data = {};
        await readVat(this.orm, tagInfo, domain, ["date:quarter"], (g, line, key, value) => {
            const range = g.__range && g.__range["date:quarter"];
            if (!range || !range.from) {
                return;
            }
            const qk = qStart(DateTime.fromISO(range.from)).toISODate();
            const q = (data[qk] = data[qk] || {});
            const l = (q[line] = q[line] || { base: 0, tax: 0 });
            l[key.startsWith("base") ? "base" : "tax"] += value;
        });
        const today = DateTime.local().startOf("day");
        const rows = [];
        for (let q = first; q <= last; q = q.plus({ months: 3 })) {
            const raw = data[q.toISODate()] || {};
            const total = (lines, k) => round2(lines.reduce((a, n) => a + ((raw[n] && raw[n][k]) || 0), 0));
            const salesTax = total(SALES, "tax");
            const purchTax = total(PURCHASES, "tax");
            const end = q.endOf("quarter").startOf("day");
            const deadline = end.plus({ months: 1 }).endOf("month").startOf("day");
            const status = today <= end ? t.notYet : today <= deadline ? t.due : t.passed;
            rows.push({
                id: `q${q.toISODate()}`, level: 0,
                cls: status === t.due ? "o_ods_rv_subtotal" : "",
                cells: [`${this.t.quarters[q.quarter - 1]} ${q.year}`,
                    total(SALES, "base"), salesTax, total(PURCHASES, "base"), purchTax, round2(salesTax - purchTax), deadline.toISODate(), status],
            });
        }
        const sum = (i) => round2(rows.reduce((a, r) => a + r.cells[i], 0));
        return {
            columns: [{ label: t.quarter, type: "text" }, { label: t.sales, type: "num" }, { label: t.salesTax, type: "num" },
                { label: t.purchases, type: "num" }, { label: t.purchTax, type: "num" }, { label: t.net, type: "num" }, { label: t.deadline, type: "date" }, { label: t.status, type: "text" }],
            rows, totals: [this.t.total, sum(1), sum(2), sum(3), sum(4), sum(5), "", ""], note: t.note,
        };
    }

    async productValues(date) {
        const domain = [["is_storable", "=", true]];
        if (this.state.productId) {
            domain.push(["id", "=", this.state.productId]);
        }
        const recs = await this.orm.searchRead("product.product", domain, ["display_name", "categ_id", "qty_available", "total_value"],
            { context: { to_date: date, active_test: false, allowed_company_ids: [this.companyId] } });
        return Object.fromEntries(recs.map((r) => [r.id, r]));
    }
    byCategory(products, values, numIndexes, open) {
        const t = this.t.sv;
        const cats = new Map();
        for (const p of products) {
            const v = values(p.id);
            if (!v.some((x) => typeof x === "number" && round2(x))) {
                continue;
            }
            const key = p.categ_id ? p.categ_id[0] : 0;
            if (!cats.has(key)) {
                cats.set(key, { label: p.categ_id ? p.categ_id[1] : t.noCateg, children: [] });
            }
            cats.get(key).children.push({ id: `p${p.id}`, level: 1, cells: [p.display_name, ...v], open: open ? () => open(p) : undefined });
        }
        return [...cats.entries()].sort((a, b) => String(a[1].label).localeCompare(String(b[1].label))).map(([key, c]) => {
            c.children.sort((a, b) => String(a.cells[0]).localeCompare(String(b.cells[0])));
            const cells = [c.label];
            const width = c.children[0].cells.length;
            for (let i = 1; i < width; i++) {
                cells.push(numIndexes.includes(i) ? round2(c.children.reduce((x, r) => x + (r.cells[i] || 0), 0)) : "");
            }
            return { id: `c${key}`, level: 0, bold: true, cls: "o_ods_rv_group", expanded: true, children: c.children, cells };
        });
    }
    totalsOf(rows, width, numIndexes) {
        const totals = [this.t.total];
        for (let i = 1; i < width; i++) {
            totals.push(numIndexes.includes(i) ? round2(rows.reduce((x, r) => x + (r.cells[i] || 0), 0)) : "");
        }
        return totals;
    }
    openMoves(p, extra) {
        this.openList("stock.move", [["product_id", "=", p.id], ["state", "=", "done"], ...(extra || [])], p.display_name);
    }
    async build_valuation() {
        const t = this.t.sv;
        const vals = await this.productValues(this.state.to);
        const products = Object.values(vals);
        const rows = this.byCategory(products, (id) => {
            const p = vals[id];
            return [round2(p.qty_available), p.qty_available ? round2(p.total_value / p.qty_available) : 0, round2(p.total_value)];
        }, [3], (p) => this.openMoves(p, [["date", "<=", this.dt(this.state.to, true)]]));
        return {
            columns: [{ label: t.product, type: "text" }, { label: t.qty, type: "qty" }, { label: t.cost, type: "num" }, { label: t.value, type: "num" }],
            rows, totals: this.totalsOf(rows, 4, [3]), note: t.valNote,
        };
    }
    async build_stock_moves_value() {
        const t = this.t.sv;
        const dayBefore = DateTime.fromISO(this.state.from).minus({ days: 1 }).toISODate();
        const moveDomain = [["company_id", "=", this.companyId], ["state", "=", "done"], ...this.dateDomain("date", true)];
        if (this.state.productId) {
            moveDomain.push(["product_id", "=", this.state.productId]);
        }
        const [open, close, ins, outs] = await Promise.all([
            this.productValues(dayBefore),
            this.productValues(this.state.to),
            readGroup(this.orm, "stock.move", [...moveDomain, ["is_in", "=", true]], ["value:sum"], ["product_id"], { lazy: false }),
            readGroup(this.orm, "stock.move", [...moveDomain, ["is_out", "=", true]], ["value:sum"], ["product_id"], { lazy: false }),
        ]);
        const sumBy = (groups) => Object.fromEntries(groups.filter((g) => g.product_id).map((g) => [g.product_id[0], Math.abs(g.value || 0)]));
        const inV = sumBy(ins);
        const outV = sumBy(outs);
        const rows = this.byCategory(Object.values(close), (id) => {
            const o = round2((open[id] && open[id].total_value) || 0);
            const c = round2(close[id].total_value || 0);
            const i = round2(inV[id] || 0);
            const x = round2(outV[id] || 0);
            return [o, i, x, round2(c - o - i + x), c];
        }, [1, 2, 3, 4, 5], (p) => this.openMoves(p, this.dateDomain("date", true)));
        return {
            columns: [{ label: t.product, type: "text" }, { label: t.opening, type: "num" }, { label: t.in, type: "num" }, { label: t.out, type: "num" },
                { label: t.adjust, type: "num" }, { label: t.closing, type: "num" }],
            rows, totals: this.totalsOf(rows, 6, [1, 2, 3, 4, 5]), note: t.movesNote,
        };
    }
    async build_cogs() {
        const t = this.t.sv;
        const moveDomain = [["company_id", "=", this.companyId], ["state", "=", "done"], ...this.dateDomain("date", true)];
        const amlDomain = [["company_id", "=", this.companyId], ["parent_state", "=", "posted"], ["move_id.move_type", "in", ["out_invoice", "out_refund"]],
            ["display_type", "=", "product"], ["product_id", "!=", false], ...this.dateDomain("date", false)];
        if (this.state.productId) {
            moveDomain.push(["product_id", "=", this.state.productId]);
            amlDomain.push(["product_id", "=", this.state.productId]);
        }
        const [outs, rets, sales] = await Promise.all([
            readGroup(this.orm, "stock.move", [...moveDomain, ["is_out", "=", true], ["location_dest_id.usage", "=", "customer"]], ["value:sum", "quantity:sum"], ["product_id"], { lazy: false }),
            readGroup(this.orm, "stock.move", [...moveDomain, ["is_in", "=", true], ["location_id.usage", "=", "customer"]], ["value:sum", "quantity:sum"], ["product_id"], { lazy: false }),
            readGroup(this.orm, "account.move.line", amlDomain, ["balance:sum"], ["product_id"], { lazy: false }),
        ]);
        const data = {};
        const get = (g) => {
            const id = g.product_id[0];
            return (data[id] = data[id] || { id, name: g.product_id[1], qty: 0, cost: 0, sales: 0 });
        };
        outs.filter((g) => g.product_id).forEach((g) => Object.assign(get(g), { qty: get(g).qty + (g.quantity || 0), cost: get(g).cost + Math.abs(g.value || 0) }));
        rets.filter((g) => g.product_id).forEach((g) => Object.assign(get(g), { qty: get(g).qty - (g.quantity || 0), cost: get(g).cost - Math.abs(g.value || 0) }));
        sales.filter((g) => g.product_id).forEach((g) => (get(g).sales += -(g.balance || 0)));
        const ids = Object.keys(data).map(Number);
        const products = ids.length ? await this.orm.read("product.product", ids, ["display_name", "categ_id"], { context: { active_test: false } }) : [];
        const rows = this.byCategory(products, (id) => {
            const d = data[id];
            const gross = round2(d.sales - d.cost);
            return [round2(d.qty), round2(d.sales), round2(d.cost), gross, d.sales ? round2((gross / d.sales) * 100) : ""];
        }, [1, 2, 3, 4], (p) => this.openMoves(p, [...this.dateDomain("date", true), "|", ["location_dest_id.usage", "=", "customer"], ["location_id.usage", "=", "customer"]]));
        for (const r of rows) {
            r.cells[5] = r.cells[2] ? round2((r.cells[4] / r.cells[2]) * 100) : "";
        }
        const totals = this.totalsOf(rows, 6, [1, 2, 3, 4]);
        totals[5] = totals[2] ? round2((totals[4] / totals[2]) * 100) : "";
        return {
            columns: [{ label: t.product, type: "text" }, { label: t.qtySold, type: "qty" }, { label: t.sales, type: "num" }, { label: t.cogs, type: "num" },
                { label: t.gross, type: "num" }, { label: t.margin, type: "pct" }],
            rows, totals, note: t.cogsNote,
        };
    }
    async build_stock_diff() {
        const t = this.t.sv;
        const [vals, [company], categs] = await Promise.all([
            this.productValues(this.state.to),
            this.orm.read("res.company", [this.companyId], ["account_stock_valuation_id"]),
            this.orm.searchRead("product.category", [], ["display_name", "property_stock_valuation_account_id"], { context: { allowed_company_ids: [this.companyId] } }),
        ]);
        const defaultAcc = company && company.account_stock_valuation_id;
        const accOfCateg = Object.fromEntries(categs.map((c) => [c.id, c.property_stock_valuation_account_id || defaultAcc]));
        const byAcc = new Map();
        for (const p of Object.values(vals)) {
            const acc = (p.categ_id && accOfCateg[p.categ_id[0]]) || defaultAcc;
            const key = acc ? acc[0] : 0;
            if (!byAcc.has(key)) {
                byAcc.set(key, { acc, cats: new Map() });
            }
            const ck = p.categ_id ? p.categ_id[0] : 0;
            const cats = byAcc.get(key).cats;
            cats.set(ck, { label: p.categ_id ? p.categ_id[1] : t.noCateg, value: ((cats.get(ck) && cats.get(ck).value) || 0) + (p.total_value || 0) });
        }
        const accIds = [...byAcc.keys()].filter(Boolean);
        const gl = accIds.length ? await readGroup(this.orm, "account.move.line", [...this.amlBase(null), ["account_id", "in", accIds], ["date", "<=", this.state.to]], ["balance:sum"], ["account_id"], { lazy: false }) : [];
        const glOf = Object.fromEntries(gl.filter((g) => g.account_id).map((g) => [g.account_id[0], g.balance || 0]));
        const rows = [...byAcc.entries()].map(([key, a]) => {
            const children = [...a.cats.entries()].filter(([, c]) => round2(c.value)).map(([ck, c]) => ({ id: `d${key}_${ck}`, level: 1, cells: [c.label, round2(c.value), "", ""] }));
            const stock = round2(children.reduce((x, r) => x + r.cells[1], 0));
            const balance = round2(glOf[key] || 0);
            return {
                id: `d${key}`, level: 0, bold: true, cls: "o_ods_rv_group", expanded: true, children,
                cells: [a.acc ? a.acc[1] : t.noCateg, stock, balance, round2(stock - balance)],
                open: key ? () => this.openList("account.move.line", [...this.amlBase(null), ["account_id", "=", key], ["date", "<=", this.state.to]], a.acc[1]) : undefined,
            };
        });
        return {
            columns: [{ label: t.account, type: "text" }, { label: t.stockValue, type: "num" }, { label: t.glValue, type: "num" }, { label: t.diff, type: "num" }],
            rows, totals: this.totalsOf(rows, 4, [1, 2, 3]), note: t.diffNote,
        };
    }

    async finFigures(from, to, withStock) {
        const sum = async (accTypes, dates) => {
            const [g] = await readGroup(this.orm, "account.move.line", [...this.amlBase(accTypes), ...dates], ["balance:sum"], [], { lazy: false });
            return (g && g.balance) || 0;
        };
        const before = DateTime.fromISO(from).minus({ days: 1 }).toISODate();
        const per = [["date", ">=", from], ["date", "<=", to]];
        const upto = (d) => [["date", "<=", d]];
        const CA = ["asset_receivable", "asset_cash", "asset_current", "asset_prepayments"];
        const CL = ["liability_payable", "liability_credit_card", "liability_current"];
        const [revenue, other, cost, expenses, dep, ca, cl, cash, recv, recv0, pay, pay0, nca, ncl] = await Promise.all([
            sum(["income"], per), sum(["income_other"], per), sum(["expense_direct_cost"], per), sum(["expense"], per), sum(["expense_depreciation"], per),
            sum(CA, upto(to)), sum(CL, upto(to)), sum(["asset_cash"], upto(to)), sum(["asset_receivable"], upto(to)), sum(["asset_receivable"], upto(before)),
            sum(["liability_payable"], upto(to)), sum(["liability_payable"], upto(before)), sum(["asset_fixed", "asset_non_current"], upto(to)), sum(["liability_non_current"], upto(to)),
        ]);
        const f = {
            revenue: -revenue, other: -other, cost, expenses, dep, ca, cl: -cl, cash, recv, recv0, pay: -pay, pay0: -pay0,
            assets: ca + nca, liabilities: -(cl + ncl), days: Math.round(DateTime.fromISO(to).diff(DateTime.fromISO(from), "days").days) + 1,
        };
        f.gross = f.revenue - f.cost;
        f.net = f.gross + f.other - f.expenses - f.dep;
        f.equity = f.assets - f.liabilities;
        if (withStock) {
            const stockValue = async (date) => {
                const recs = await this.orm.searchRead("product.product", [["is_storable", "=", true]], ["total_value"],
                    { context: { to_date: date, active_test: false, allowed_company_ids: [this.companyId] } });
                return recs.reduce((x, r) => x + (r.total_value || 0), 0);
            };
            const [inv, inv0, bills, outs, rets] = await Promise.all([
                stockValue(to).catch(() => 0), stockValue(before).catch(() => 0),
                readGroup(this.orm, "account.move", [["company_id", "=", this.companyId], ["state", "=", "posted"], ["move_type", "in", ["in_invoice", "in_refund"]], ["date", ">=", from], ["date", "<=", to]], ["amount_untaxed_signed:sum"], [], { lazy: false }),
                readGroup(this.orm, "stock.move", [["company_id", "=", this.companyId], ["state", "=", "done"], ["is_out", "=", true], ["location_dest_id.usage", "=", "customer"], ["date", ">=", this.dt(from)], ["date", "<=", this.dt(to, true)]], ["value:sum"], [], { lazy: false }).catch(() => []),
                readGroup(this.orm, "stock.move", [["company_id", "=", this.companyId], ["state", "=", "done"], ["is_in", "=", true], ["location_id.usage", "=", "customer"], ["date", ">=", this.dt(from)], ["date", "<=", this.dt(to, true)]], ["value:sum"], [], { lazy: false }).catch(() => []),
            ]);
            f.inv = inv;
            f.inv0 = inv0;
            f.purchases = -((bills[0] && bills[0].amount_untaxed_signed) || 0);
            f.cogs = f.cost || Math.abs((outs[0] && outs[0].value) || 0) - Math.abs((rets[0] && rets[0].value) || 0);
        }
        return f;
    }
    async build_profitability() {
        const t = this.t.fa;
        const types = await this.accountsByType();
        const groups = await readGroup(this.orm, "account.move.line", [...this.amlBase(PNL_TYPES), ["date", ">=", this.state.from], ["date", "<=", this.state.to]],
            ["balance:sum"], ["date:month", "account_id"], { lazy: false });
        const months = new Map();
        for (let m = DateTime.fromISO(this.state.from).startOf("month"); m <= DateTime.fromISO(this.state.to); m = m.plus({ months: 1 })) {
            months.set(m.toFormat("yyyy-MM", { numberingSystem: "latn" }), { m, revenue: 0, cost: 0, other: 0, expenses: 0 });
        }
        for (const g of groups) {
            const range = g.__range["date:month"];
            const e = range && range.from && months.get(String(range.from).slice(0, 7));
            const type = g.account_id && types[g.account_id[0]];
            if (!e || !type) {
                continue;
            }
            const b = g.balance || 0;
            if (type === "income") {
                e.revenue -= b;
            } else if (type === "income_other") {
                e.other -= b;
            } else if (type === "expense_direct_cost") {
                e.cost += b;
            } else {
                e.expenses += b;
            }
        }
        const pct = (a, b) => (b ? round2((a / b) * 100) : "");
        const line = (label, e) => {
            const gross = e.revenue - e.cost;
            const net = gross + e.other - e.expenses;
            return [label, round2(e.revenue), round2(e.cost), round2(gross), pct(gross, e.revenue), round2(e.other), round2(e.expenses), round2(net), pct(net, e.revenue)];
        };
        const rows = [...months.values()].map((e) => ({
            id: e.m.toFormat("yyyy-MM", { numberingSystem: "latn" }), level: 0, cells: line(`${this.t.months[e.m.month - 1]} ${e.m.year}`, e),
            open: () => this.openList("account.move.line", [...this.amlBase(PNL_TYPES), ["date", ">=", e.m.toISODate()], ["date", "<=", e.m.endOf("month").toISODate()]], `${this.t.months[e.m.month - 1]} ${e.m.year}`),
        }));
        const all = [...months.values()].reduce((a, e) => ({ revenue: a.revenue + e.revenue, cost: a.cost + e.cost, other: a.other + e.other, expenses: a.expenses + e.expenses }), { revenue: 0, cost: 0, other: 0, expenses: 0 });
        const totals = line(this.t.total, all);
        return {
            columns: [{ label: t.month, type: "text" }, { label: t.revenue, type: "num" }, { label: t.cost, type: "num" }, { label: t.gross, type: "num" }, { label: t.grossM, type: "pct" },
                { label: t.other, type: "num" }, { label: `${t.expenses} + ${t.dep}`, type: "num" }, { label: t.net, type: "num" }, { label: t.netM, type: "pct" }],
            rows, totals, note: t.profNote,
        };
    }
    async build_period_compare() {
        const t = this.t.fa;
        const p = this.previousRange;
        const [cur, prev] = await Promise.all([this.finFigures(this.state.from, this.state.to), this.finFigures(p.from, p.to)]);
        const change = (a, b) => (b ? round2(((a - b) / Math.abs(b)) * 100) : "");
        const row = (id, label, key, bold) => ({ id, level: 1, bold: !!bold, cls: bold ? "o_ods_rv_subtotal" : "", cells: [label, round2(cur[key]), round2(prev[key]), round2(cur[key] - prev[key]), change(cur[key], prev[key])] });
        const head = (id, label, children) => ({ id, level: 0, bold: true, cls: "o_ods_rv_group", expanded: true, children, cells: [label, "", "", "", ""] });
        const rows = [
            head("pnl", t.pnl, [row("rev", t.revenue, "revenue"), row("cost", t.cost, "cost"), row("gross", t.gross, "gross", true), row("other", t.other, "other"),
                row("exp", t.expenses, "expenses"), row("dep", t.dep, "dep"), row("net", t.net, "net", true)]),
            head("pos", t.position, [row("assets", t.assets, "assets"), row("liab", t.liabilities, "liabilities"), row("equity", t.equity, "equity", true),
                row("cash", t.cash, "cash"), row("recv", t.receivables, "recv"), row("pay", t.payables, "pay")]),
        ];
        const fmt = (r) => `\u2066${DateTime.fromISO(r.from).toFormat("dd/MM/yyyy", { numberingSystem: "latn" })} – ${DateTime.fromISO(r.to).toFormat("dd/MM/yyyy", { numberingSystem: "latn" })}\u2069`;
        return {
            columns: [{ label: t.item, type: "text" }, { label: `${t.current} (${fmt({ from: this.state.from, to: this.state.to })})`, type: "num" },
                { label: `${t.previous} (${fmt(p)})`, type: "num" }, { label: t.change, type: "num" }, { label: t.changeP, type: "pct" }],
            rows, totals: null, note: t.compNote,
        };
    }
    async build_ratios() {
        const t = this.t.kpi;
        const p = this.previousRange;
        const [cur, prev] = await Promise.all([this.finFigures(this.state.from, this.state.to, true), this.finFigures(p.from, p.to, true)]);
        const div = (a, b) => (b && Math.abs(b) > 0.005 ? a / b : null);
        const avg = (a, b) => (a + b) / 2;
        const calc = (f) => {
            const invTurn = div(f.cogs, avg(f.inv, f.inv0));
            const arTurn = div(f.revenue, avg(f.recv, f.recv0));
            const apTurn = div(f.purchases, avg(f.pay, f.pay0));
            return {
                current: div(f.ca, f.cl), quick: div(f.cash + f.recv, f.cl), cashRatio: div(f.cash, f.cl), wc: f.ca - f.cl,
                grossM: div(f.gross, f.revenue), netM: div(f.net, f.revenue), roa: div(f.net, f.assets), roe: div(f.net, f.equity),
                debt: div(f.liabilities, f.assets), de: div(f.liabilities, f.equity), eqRatio: div(f.equity, f.assets),
                assetTurn: div(f.revenue, f.assets), opex: div(f.expenses + f.dep, f.revenue), costRatio: div(f.cost, f.revenue),
                invTurn, invDays: invTurn ? f.days / invTurn : null, arTurn, arDays: arTurn ? f.days / arTurn : null, apTurn, apDays: apTurn ? f.days / apTurn : null,
            };
        };
        const c = calc(cur);
        const o = calc(prev);
        const KIND = { wc: "amount", grossM: "pct", netM: "pct", roa: "pct", roe: "pct", debt: "pct", eqRatio: "pct", opex: "pct", costRatio: "pct", invDays: "days", arDays: "days", apDays: "days" };
        const show = (key, v) => {
            if (v === null || v === undefined || !isFinite(v)) {
                return "—";
            }
            const kind = KIND[key] || "times";
            if (kind === "pct") {
                return `${formatCell("num", round2(v * 100))}%`;
            }
            if (kind === "amount") {
                return formatCell("num", round2(v));
            }
            if (kind === "days") {
                return `${Math.round(v)} ${t.days}`;
            }
            return `${formatCell("num", round2(v))} ${t.times}`;
        };
        const GROUPS = {
            liquidity: ["current", "quick", "cashRatio", "wc"],
            profitability: ["grossM", "netM", "roa", "roe"],
            leverage: ["debt", "de", "eqRatio"],
            efficiency: ["assetTurn", "opex", "costRatio"],
            turnover: ["invTurn", "invDays", "arTurn", "arDays", "apTurn", "apDays"],
        };
        const cards = Object.entries(GROUPS).map(([g, keys]) => ({
            key: g, title: t.groups[g],
            items: keys.map((k) => {
                const up = c[k] !== null && o[k] !== null && isFinite(c[k]) && isFinite(o[k]) ? (c[k] > o[k] + 1e-9 ? 1 : c[k] < o[k] - 1e-9 ? -1 : 0) : 0;
                return { key: k, name: t[k], value: show(k, c[k]), prev: show(k, o[k]), formula: t.f[k], trend: up, neg: c[k] !== null && c[k] < 0 };
            }),
        }));
        const rows = cards.flatMap((g) => [
            { id: g.key, level: 0, bold: true, cls: "o_ods_rv_group", cells: [g.title, "", "", ""] },
            ...g.items.map((i) => ({ id: `${g.key}_${i.key}`, level: 1, cells: [i.name, i.value, i.prev, i.formula] })),
        ]);
        return {
            columns: [{ label: t.name, type: "text" }, { label: t.value, type: "text" }, { label: t.previous, type: "text" }, { label: t.formula, type: "text" }],
            rows, cards, totals: null, note: t.note,
        };
    }

    titled(id, label, children, width, numIndexes) {
        const cells = [label];
        for (let i = 1; i < width; i++) {
            cells.push(numIndexes.includes(i) ? round2(children.reduce((x, r) => x + (typeof r.cells[i] === "number" ? r.cells[i] : 0), 0)) : "");
        }
        return { id, level: 0, bold: true, cls: "o_ods_rv_group", expanded: true, children, cells };
    }
    productDomain() {
        return this.state.productId ? [["product_id", "=", this.state.productId]] : [];
    }
    async build_inventory_count() {
        const t = this.t.si;
        const base = [["company_id", "=", this.companyId], ...this.productDomain()];
        const [pending, moves] = await Promise.all([
            this.orm.searchRead("stock.quant", [...base, ["location_id.usage", "=", "internal"], ["inventory_quantity_set", "=", true]],
                ["product_id", "location_id", "lot_id", "quantity", "inventory_quantity", "inventory_diff_quantity", "inventory_date"], { limit: LINES_LIMIT }),
            this.orm.searchRead("stock.move", [...base, ["state", "=", "done"], ["is_inventory", "=", true], ...this.dateDomain("date", true)],
                ["product_id", "location_id", "location_dest_id", "location_dest_usage", "quantity", "value", "date"], { order: "date desc, id desc", limit: LINES_LIMIT }),
        ]);
        const pendRows = pending.map((q) => ({
            id: `q${q.id}`, level: 1, cells: [`${q.location_id[1]} — ${q.product_id[1]}${q.lot_id ? ` (${q.lot_id[1]})` : ""}`, q.inventory_date || "", q.quantity, q.inventory_quantity, round2(q.inventory_diff_quantity), ""],
        }));
        const appRows = moves.map((m) => {
            const into = m.location_dest_usage === "internal";
            return { id: `m${m.id}`, level: 1, cells: [`${(into ? m.location_dest_id : m.location_id)[1]} — ${m.product_id[1]}`, m.date, "", "", round2((into ? 1 : -1) * m.quantity), round2((into ? 1 : -1) * Math.abs(m.value || 0))],
                open: () => this.openRecord("stock.move", m.id) };
        });
        const rows = [];
        if (pendRows.length) {
            rows.push(this.titled("pending", t.pending, pendRows, 6, [4]));
        }
        rows.push(this.titled("applied", t.applied, appRows, 6, [4, 5]));
        return {
            columns: [{ label: t.location, type: "text" }, { label: t.date, type: "date" }, { label: t.systemQty, type: "qty" }, { label: t.counted, type: "qty" }, { label: t.diffQty, type: "qty" }, { label: t.diffValue, type: "num" }],
            rows, totals: null, note: t.countNote,
        };
    }
    async build_stock_adjustments() {
        const t = this.t.si;
        const base = [["company_id", "=", this.companyId], ["state", "=", "done"], ...this.productDomain(), ...this.dateDomain("date", true)];
        const [gains, losses] = await Promise.all([
            readGroup(this.orm, "stock.move", [...base, ["location_id.usage", "=", "inventory"], ["location_dest_id.usage", "=", "internal"]], ["quantity:sum", "value:sum"], ["location_id", "product_id"], { lazy: false }),
            readGroup(this.orm, "stock.move", [...base, ["location_id.usage", "=", "internal"], ["location_dest_id.usage", "=", "inventory"]], ["quantity:sum", "value:sum"], ["location_dest_id", "product_id"], { lazy: false }),
        ]);
        const byLoc = new Map();
        const add = (loc, prod, qtyI, qtyD, valI, valD) => {
            const key = loc ? loc[0] : 0;
            if (!byLoc.has(key)) {
                byLoc.set(key, { label: loc ? loc[1] : "", products: new Map() });
            }
            const pm = byLoc.get(key).products;
            const e = pm.get(prod[0]) || { name: prod[1], qi: 0, qd: 0, vi: 0, vd: 0 };
            Object.assign(e, { qi: e.qi + qtyI, qd: e.qd + qtyD, vi: e.vi + valI, vd: e.vd + valD });
            pm.set(prod[0], e);
        };
        gains.filter((g) => g.product_id).forEach((g) => add(g.location_id, g.product_id, g.quantity || 0, 0, Math.abs(g.value || 0), 0));
        losses.filter((g) => g.product_id).forEach((g) => add(g.location_dest_id, g.product_id, 0, g.quantity || 0, 0, Math.abs(g.value || 0)));
        const rows = [...byLoc.entries()].map(([key, l]) => this.titled(`l${key}`, l.label, [...l.products.entries()].map(([pid, e]) => ({
            id: `l${key}_${pid}`, level: 1, cells: [e.name, round2(e.qi), round2(e.vi), round2(e.qd), round2(e.vd), round2(e.vi - e.vd)],
            open: () => this.openMoves({ id: pid, display_name: e.name }, [...this.dateDomain("date", true), "|", ["location_id", "=", key], ["location_dest_id", "=", key]]),
        })), 6, [2, 4, 5]));
        return {
            columns: [{ label: t.location, type: "text" }, { label: t.incQty, type: "qty" }, { label: t.incValue, type: "num" }, { label: t.decQty, type: "qty" }, { label: t.decValue, type: "num" }, { label: t.netValue, type: "num" }],
            rows, totals: this.totalsOf(rows, 6, [2, 4, 5]), note: t.adjNote,
        };
    }
    async build_stock_aging() {
        const t = this.t.si;
        const o = this.state.opts;
        const ref = (this.state.to ? DateTime.fromISO(this.state.to) : DateTime.local()).startOf("day");
        const step = Number(o.cols) || 0;
        const limits = step ? [step, 2 * step, 3 * step, 4 * step] : [30, 60, 90, 180];
        const buckets = [t.agingUpTo(limits[0]), t.agingRange(limits[0] + 1, limits[1]), t.agingRange(limits[1] + 1, limits[2]),
            t.agingRange(limits[2] + 1, limits[3]), t.agingOver(limits[3])];
        const categ = this.state.categId ? [["product_id.categ_id", "child_of", this.state.categId]] : [];
        const ageOf = (d) => (d ? Math.max(0, Math.floor(ref.diff(DateTime.fromSQL(String(d), { zone: "utc" }).toLocal().startOf("day"), "days").days)) : 0);
        let items = [];
        let note = t.agingNote;
        if (o.basis === "fifo") {
            const svl = await this.fieldsOf("stock.valuation.layer").catch(() => ({}));
            const base = [["company_id", "=", this.companyId], ["remaining_qty", ">", 0], ...this.productDomain(), ...categ];
            if (svl && svl.remaining_qty) {
                const ls = await this.orm.searchRead("stock.valuation.layer", base, ["product_id", "remaining_qty", "remaining_value", "create_date"], { limit: 50000 });
                items = ls.map((l) => ({ pid: l.product_id[0], qty: l.remaining_qty, value: l.remaining_value, days: ageOf(l.create_date) }));
            } else {
                const mbase = [["company_id", "=", this.companyId], ["remaining_qty", "=", true], ...this.productDomain(), ...categ];
                const ms = await this.orm.searchRead("stock.move", mbase, ["product_id", "remaining_qty", "remaining_value", "date"], { limit: 50000 });
                items = ms.filter((m) => m.remaining_qty > 0).map((m) => ({ pid: m.product_id[0], qty: m.remaining_qty, value: m.remaining_value, days: ageOf(m.date) }));
            }
            note = t.agingNoteFifo;
        } else {
            const wh = this.state.warehouseId ? [["location_id.warehouse_id", "=", this.state.warehouseId]] : [];
            const quants = await this.orm.searchRead("stock.quant", [["company_id", "=", this.companyId], ["location_id.usage", "=", "internal"], ["quantity", ">", 0],
                ...this.productDomain(), ...categ, ...wh], ["product_id", "quantity", "value", "in_date"], { limit: 50000 });
            items = quants.map((q) => ({ pid: q.product_id[0], qty: q.quantity, value: q.value || 0, days: ageOf(q.in_date) }));
        }
        const qtyMode = o.measure === "qty";
        const data = {};
        for (const it of items) {
            let b = limits.findIndex((l) => it.days <= l);
            b = b < 0 ? 4 : b;
            const e = (data[it.pid] = data[it.pid] || { qty: 0, value: 0, v: [0, 0, 0, 0, 0] });
            e.qty += it.qty;
            e.value += it.value;
            e.v[b] += qtyMode ? it.qty : it.value;
        }
        let ids = Object.keys(data).map(Number);
        if (o.show === "old") {
            ids = ids.filter((id) => Math.abs(data[id].v[4]) > 1e-6);
        }
        const products = ids.length ? await this.orm.read("product.product", ids, ["display_name", "categ_id"], { context: { active_test: false } }) : [];
        const wh = this.state.warehouseId && o.basis !== "fifo" ? [["location_id.warehouse_id", "=", this.state.warehouseId]] : [];
        const rows = this.byCategory(products, (id) => {
            const e = data[id];
            return [round2(e.qty), ...e.v.map(round2), round2(qtyMode ? e.qty : e.value)];
        }, [2, 3, 4, 5, 6, 7], (p) => this.openList("stock.quant", [["product_id", "=", p.id], ["location_id.usage", "=", "internal"], ...wh], p.display_name));
        const numType = qtyMode ? "qty" : "num";
        return {
            columns: [{ label: t.product, type: "text" }, { label: t.qty, type: "qty" }, ...buckets.map((b) => ({ label: b, type: numType })),
                { label: qtyMode ? t.qty : t.value, type: numType }],
            rows, totals: this.totalsOf(rows, 8, [2, 3, 4, 5, 6, 7]), note,
        };
    }
    async build_item_movement() {
        const t = this.t.si;
        const outDomain = [["company_id", "=", this.companyId], ["state", "=", "done"], ["location_id.usage", "=", "internal"], ["location_dest_id.usage", "not in", ["internal", "transit"]],
            ...this.productDomain(), ...this.dateDomain("date", true)];
        const [outs, products] = await Promise.all([
            readGroup(this.orm, "stock.move", outDomain, ["quantity:sum", "date:max"], ["product_id"], { lazy: false }),
            this.orm.searchRead("product.product", [["is_storable", "=", true], ...(this.state.productId ? [["id", "=", this.state.productId]] : [])], ["display_name", "qty_available"],
                { context: { active_test: false, allowed_company_ids: [this.companyId] } }),
        ]);
        const out = Object.fromEntries(outs.filter((g) => g.product_id).map((g) => [g.product_id[0], g]));
        const today = DateTime.local().startOf("day");
        const total = outs.reduce((a, g) => a + (g.quantity || 0), 0);
        const moving = products.filter((p) => out[p.id]).sort((a, b) => (out[b.id].quantity || 0) - (out[a.id].quantity || 0));
        const row = (p) => {
            const g = out[p.id];
            const last = g && g.date ? DateTime.fromSQL(String(g.date), { zone: "utc" }).toLocal() : null;
            return {
                id: `i${p.id}`, level: 1,
                cells: [p.display_name, round2(p.qty_available), g ? round2(g.quantity) : 0, g ? g.__count : 0, last ? last.toISODate() : "", last ? Math.max(0, Math.floor(today.diff(last.startOf("day"), "days").days)) : ""],
                open: () => this.openMoves(p, outDomain.filter((d) => d[0] !== "product_id")),
            };
        };
        const fast = [];
        const slow = [];
        let cum = 0;
        for (const p of moving) {
            (cum < total * 0.8 ? fast : slow).push(row(p));
            cum += out[p.id].quantity || 0;
        }
        const dead = products.filter((p) => !out[p.id] && p.qty_available > 0).map(row);
        const rows = [["fast", t.fast, fast], ["slow", t.slow, slow], ["dead", t.dead, dead]].filter(([, , c]) => c.length).map(([k, l, c]) => this.titled(k, `${l} (${c.length})`, c, 6, [1, 2, 3]));
        return {
            columns: [{ label: t.product, type: "text" }, { label: t.onHand, type: "qty" }, { label: t.outQty, type: "qty" }, { label: t.outCount, type: "qty" }, { label: t.lastOut, type: "date" }, { label: t.daysSince, type: "qty" }],
            rows, totals: null, note: t.moveNote,
        };
    }
    async build_forecast() {
        const t = this.t.si;
        const recs = await this.orm.searchRead("product.product", [["is_storable", "=", true], ...(this.state.productId ? [["id", "=", this.state.productId]] : [])],
            ["display_name", "categ_id", "qty_available", "incoming_qty", "outgoing_qty", "virtual_available", "free_qty"], { context: { allowed_company_ids: [this.companyId] } });
        const vals = Object.fromEntries(recs.map((r) => [r.id, r]));
        const rows = this.byCategory(recs, (id) => {
            const r = vals[id];
            return [round2(r.qty_available), round2(r.incoming_qty), round2(r.outgoing_qty), round2(r.virtual_available), round2(r.free_qty)];
        }, [], (p) => this.openMoves(p, [["state", "not in", ["done", "cancel", "draft"]]]));
        return {
            columns: [{ label: t.product, type: "text" }, { label: t.onHand, type: "qty" }, { label: t.incoming, type: "qty" }, { label: t.outgoing, type: "qty" }, { label: t.forecast, type: "qty" }, { label: t.free, type: "qty" }],
            rows, totals: null, note: t.forecastNote,
        };
    }
    async build_reorder() {
        const t = this.t.si;
        const [ops, products] = await Promise.all([
            this.orm.searchRead("stock.warehouse.orderpoint", [["company_id", "=", this.companyId], ["trigger", "!=", false], ...this.productDomain()],
                ["product_id", "location_id", "product_min_qty", "product_max_qty", "qty_on_hand", "qty_forecast", "qty_to_order"], { limit: LINES_LIMIT }),
            this.orm.searchRead("product.product", [["is_storable", "=", true], ["virtual_available", "<", 0], ...(this.state.productId ? [["id", "=", this.state.productId]] : [])],
                ["display_name", "qty_available", "virtual_available"], { context: { allowed_company_ids: [this.companyId] } }),
        ]);
        const withRule = new Set(ops.map((o) => o.product_id[0]));
        const opRow = (o) => ({
            id: `o${o.id}`, level: 1, cells: [`${o.product_id[1]} — ${o.location_id[1]}`, o.product_min_qty, o.product_max_qty, round2(o.qty_on_hand), round2(o.qty_forecast), round2(o.qty_to_order)],
            open: () => this.openRecord("stock.warehouse.orderpoint", o.id),
        });
        const below = ops.filter((o) => o.qty_forecast < o.product_min_qty).map(opRow);
        const ok = ops.filter((o) => o.qty_forecast >= o.product_min_qty).map(opRow);
        const short = products.filter((p) => !withRule.has(p.id)).map((p) => ({
            id: `s${p.id}`, level: 1, cells: [p.display_name, "", "", round2(p.qty_available), round2(p.virtual_available), round2(-p.virtual_available)],
            open: () => this.openMoves(p, [["state", "not in", ["done", "cancel", "draft"]]]),
        }));
        const rows = [["below", t.below, below], ["short", t.shortage, short], ["ok", t.ok, ok]].filter(([, , c]) => c.length)
            .map(([k, l, c]) => ({ ...this.titled(k, `${l} (${c.length})`, c, 6, []), expanded: k !== "ok" }));
        return {
            columns: [{ label: t.product, type: "text" }, { label: t.min, type: "qty" }, { label: t.max, type: "qty" }, { label: t.onHand, type: "qty" }, { label: t.forecast, type: "qty" }, { label: t.toOrder, type: "qty" }],
            rows, totals: null, note: t.reorderNote,
        };
    }
    async build_inventory_turnover() {
        const t = this.t.si;
        const dayBefore = DateTime.fromISO(this.state.from).minus({ days: 1 }).toISODate();
        const moveDomain = [["company_id", "=", this.companyId], ["state", "=", "done"], ...this.productDomain(), ...this.dateDomain("date", true)];
        const [open, close, outs, rets] = await Promise.all([
            this.productValues(dayBefore),
            this.productValues(this.state.to),
            readGroup(this.orm, "stock.move", [...moveDomain, ["is_out", "=", true], ["location_dest_id.usage", "=", "customer"]], ["value:sum"], ["product_id"], { lazy: false }),
            readGroup(this.orm, "stock.move", [...moveDomain, ["is_in", "=", true], ["location_id.usage", "=", "customer"]], ["value:sum"], ["product_id"], { lazy: false }),
        ]);
        const cogs = {};
        outs.filter((g) => g.product_id).forEach((g) => (cogs[g.product_id[0]] = (cogs[g.product_id[0]] || 0) + Math.abs(g.value || 0)));
        rets.filter((g) => g.product_id).forEach((g) => (cogs[g.product_id[0]] = (cogs[g.product_id[0]] || 0) - Math.abs(g.value || 0)));
        const days = Math.round(DateTime.fromISO(this.state.to).diff(DateTime.fromISO(this.state.from), "days").days) + 1;
        const ratio = (c, a) => (a > 0.005 ? round2(c / a) : "");
        const daysOf = (r) => (r ? Math.round(days / r) : "");
        const rows = this.byCategory(Object.values(close), (id) => {
            const o = (open[id] && open[id].total_value) || 0;
            const c = close[id].total_value || 0;
            const avg = (o + c) / 2;
            const cg = cogs[id] || 0;
            const r = ratio(cg, avg);
            return [round2(o), round2(c), round2(avg), round2(cg), r, daysOf(r)];
        }, [1, 2, 3, 4], (p) => this.openMoves(p, this.dateDomain("date", true)));
        for (const r of rows) {
            r.cells[5] = ratio(r.cells[4], r.cells[3]);
            r.cells[6] = daysOf(r.cells[5]);
        }
        const totals = this.totalsOf(rows, 7, [1, 2, 3, 4]);
        totals[5] = ratio(totals[4], totals[3]);
        totals[6] = daysOf(totals[5]);
        return {
            columns: [{ label: t.product, type: "text" }, { label: t.openV, type: "num" }, { label: t.closeV, type: "num" }, { label: t.avgV, type: "num" }, { label: t.cogs, type: "num" },
                { label: t.turnover, type: "qty" }, { label: t.daysInStock, type: "qty" }],
            rows, totals, note: t.turnNote,
        };
    }

    async build_quote_conversion() {
        const t = this.t.sp;
        const domain = [...(this.def.domain || []), ["company_id", "=", this.companyId], ...this.dateDomain("date_order", true)];
        if (this.state.partnerId) {
            domain.push(["partner_id", "child_of", this.state.partnerId]);
        }
        const groups = await readGroup(this.orm, "sale.order", domain, ["amount_untaxed:sum"], ["user_id", "state"], { lazy: false });
        const people = new Map();
        for (const g of groups) {
            const key = g.user_id ? g.user_id[0] : 0;
            if (!people.has(key)) {
                people.set(key, { label: g.user_id ? g.user_id[1] : this.t.undefined, all: 0, sale: 0, cancel: 0, quoted: 0, won: 0 });
            }
            const e = people.get(key);
            e.all += g.__count;
            e.quoted += g.amount_untaxed || 0;
            if (g.state === "sale") {
                e.sale += g.__count;
                e.won += g.amount_untaxed || 0;
            } else if (g.state === "cancel") {
                e.cancel += g.__count;
            }
        }
        const pct = (a, b) => (b ? round2((a / b) * 100) : "");
        const rows = [...people.entries()].sort((a, b) => b[1].won - a[1].won).map(([key, e]) => ({
            id: `u${key}`, level: 0, cells: [e.label, e.all, e.sale, e.cancel, pct(e.sale, e.all), round2(e.quoted), round2(e.won)],
            open: () => this.openList("sale.order", [...domain, ["user_id", "=", key || false]], e.label),
        }));
        const sum = (i) => rows.reduce((a, r) => a + r.cells[i], 0);
        return {
            columns: [{ label: t.person, type: "text" }, { label: t.quotes, type: "qty" }, { label: t.confirmed, type: "qty" }, { label: t.cancelled, type: "qty" },
                { label: t.conversion, type: "pct" }, { label: t.quoted, type: "num" }, { label: t.won, type: "num" }],
            rows, totals: [this.t.total, sum(1), sum(2), sum(3), pct(sum(2), sum(1)), round2(sum(5)), round2(sum(6))], note: t.convNote,
        };
    }
    async build_inactive_customers() {
        const t = this.t.sp;
        const from = DateTime.fromISO(this.state.from);
        const base = [...(this.def.domain || []), ["company_id", "=", this.companyId], ["state", "=", "posted"], ["move_type", "=", "out_invoice"]];
        const before = [...base, ["invoice_date", "<", from.toISODate()], ["invoice_date", ">=", from.minus({ months: 12 }).toISODate()]];
        const [prev, inPeriod] = await Promise.all([
            this.orm.searchRead("account.move", before, ["partner_id", "invoice_user_id", "invoice_date", "amount_untaxed_signed"], { order: "invoice_date desc, id desc", limit: 20000 }),
            readGroup(this.orm, "account.move", [["company_id", "=", this.companyId], ["state", "=", "posted"], ["move_type", "=", "out_invoice"],
                ["invoice_date", ">=", this.state.from], ["invoice_date", "<=", this.state.to]], ["amount_untaxed_signed:sum"], ["commercial_partner_id"], { lazy: false }),
        ]);
        const active = new Set(inPeriod.filter((g) => g.commercial_partner_id).map((g) => g.commercial_partner_id[0]));
        const partnerIds = [...new Set(prev.filter((i) => i.partner_id).map((i) => i.partner_id[0]))];
        const partners = partnerIds.length ? await this.orm.read("res.partner", partnerIds, ["commercial_partner_id"]) : [];
        const commercial = Object.fromEntries(partners.map((p) => [p.id, p.commercial_partner_id]));
        const customers = new Map();
        for (const inv of prev) {
            const cp = inv.partner_id && commercial[inv.partner_id[0]];
            if (!cp || active.has(cp[0])) {
                continue;
            }
            if (!customers.has(cp[0])) {
                customers.set(cp[0], { name: cp[1], user: inv.invoice_user_id, last: inv.invoice_date, count: 0, amount: 0 });
            }
            const c = customers.get(cp[0]);
            c.count += 1;
            c.amount += inv.amount_untaxed_signed || 0;
        }
        const today = DateTime.local().startOf("day");
        const people = new Map();
        for (const [id, c] of customers) {
            const key = c.user ? c.user[0] : 0;
            if (!people.has(key)) {
                people.set(key, { label: c.user ? c.user[1] : this.t.undefined, children: [] });
            }
            people.get(key).children.push({
                id: `c${id}`, level: 1, cells: [c.name, c.last, c.count, round2(c.amount), Math.floor(today.diff(DateTime.fromISO(c.last), "days").days)],
                open: () => this.openList("account.move", [...base, ["commercial_partner_id", "=", id]], c.name),
            });
        }
        const rows = [...people.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label)).map(([key, p]) => {
            p.children.sort((a, b) => b.cells[3] - a.cells[3]);
            return { id: `u${key}`, level: 0, bold: true, cls: "o_ods_rv_group", expanded: true, children: p.children,
                cells: [`${p.label} — ${t.customers(p.children.length)}`, "", round2(p.children.reduce((a, r) => a + r.cells[2], 0)), round2(p.children.reduce((a, r) => a + r.cells[3], 0)), ""] };
        });
        return {
            columns: [{ label: t.person, type: "text" }, { label: t.lastInvoice, type: "date" }, { label: t.invoices, type: "qty" }, { label: t.amount, type: "num" }, { label: t.daysSince, type: "qty" }],
            rows, totals: null, note: t.inactiveNote,
        };
    }

    async build_movement() {
        const base = [["company_id", "=", this.companyId], ["state", "=", "done"]];
        if (this.state.productId) {
            base.push(["product_id", "=", this.state.productId]);
        }
        const inDom = [["location_dest_id.usage", "=", "internal"], ["location_id.usage", "!=", "internal"]];
        const outDom = [["location_id.usage", "=", "internal"], ["location_dest_id.usage", "!=", "internal"]];
        const from = this.dt(this.state.from, false);
        const to = this.dt(this.state.to, true);
        const t = this.t;
        const columns = [{ label: t.productRef, type: "text" }, { label: t.date, type: "date" }, { label: t.fromLoc, type: "text" }, { label: t.toLoc, type: "text" },
            { label: t.opening, type: "qty" }, { label: t.inQty, type: "qty" }, { label: t.outQty, type: "qty" }, { label: t.balance, type: "qty" }];
        const lines = async (productId, opening, level) => {
            const recs = await this.orm.searchRead("stock.move.line",
                [...base, ["product_id", "=", productId], ["date", ">=", from], ["date", "<=", to], "|", ["location_id.usage", "=", "internal"], ["location_dest_id.usage", "=", "internal"]],
                ["date", "reference", "location_id", "location_dest_id", "quantity_product_uom", "picking_id", "move_id"], { order: "date, id", limit: LINES_LIMIT });
            const locIds = [...new Set(recs.flatMap((r) => [r.location_id[0], r.location_dest_id[0]]))];
            const locs = locIds.length ? await this.orm.read("stock.location", locIds, ["usage"]) : [];
            const usage = Object.fromEntries(locs.map((l) => [l.id, l.usage]));
            let run = opening;
            return recs.map((r) => {
                const src = usage[r.location_id[0]] === "internal";
                const dst = usage[r.location_dest_id[0]] === "internal";
                const qty = r.quantity_product_uom || 0;
                const qin = dst ? qty : 0;
                const qout = src ? qty : 0;
                run = round2(run + qin - qout);
                return {
                    id: `m${r.id}`, level, cells: [r.reference || "", r.date, r.location_id[1], r.location_dest_id[1], "", qin || "", qout || "", run],
                    open: () => (r.picking_id ? this.openRecord("stock.picking", r.picking_id[0]) : this.openRecord("stock.move", r.move_id && r.move_id[0])),
                };
            });
        };
        const rg = (dom) => readGroup(this.orm, "stock.move.line", [...base, ...dom], ["quantity_product_uom:sum"], ["product_id"], { lazy: false });
        const [inBefore, outBefore, inPeriod, outPeriod] = await Promise.all([
            rg([...inDom, ["date", "<", from]]), rg([...outDom, ["date", "<", from]]),
            rg([...inDom, ["date", ">=", from], ["date", "<=", to]]), rg([...outDom, ["date", ">=", from], ["date", "<=", to]]),
        ]);
        const map = new Map();
        const add = (groups, key, sign) => groups.forEach((g) => {
            const id = g.product_id && g.product_id[0];
            if (!map.has(id)) {
                map.set(id, { id, label: g.product_id ? g.product_id[1] : t.undefined, opening: 0, in: 0, out: 0 });
            }
            map.get(id)[key] += sign * (g.quantity_product_uom || 0);
        });
        add(inBefore, "opening", 1);
        add(outBefore, "opening", -1);
        add(inPeriod, "in", 1);
        add(outPeriod, "out", 1);
        if (this.state.productId) {
            const e = map.get(this.state.productId) || { opening: 0 };
            const opening = round2(e.opening);
            const detail = await lines(this.state.productId, opening, 0);
            const closing = detail.length ? detail[detail.length - 1].cells[7] : opening;
            return {
                columns, rows: [{ id: "opening", level: 0, bold: true, cls: "o_ods_rv_group", cells: [t.opening, this.state.from, "", "", opening, "", "", opening] }, ...detail],
                totals: [t.total, "", "", "", opening, round2(e.in || 0), round2(e.out || 0), closing],
            };
        }
        const rows = [...map.values()].sort((a, b) => a.label.localeCompare(b.label)).map((e) => ({
            id: `p${e.id}`, level: 0, bold: true, cls: "o_ods_rv_group",
            cells: [e.label, "", "", "", round2(e.opening), round2(e.in), round2(e.out), round2(e.opening + e.in - e.out)],
            loader: () => lines(e.id, round2(e.opening), 1),
        }));
        const sum = (i) => round2(rows.reduce((a, r) => a + r.cells[i], 0));
        return { columns, rows, totals: [t.total, "", "", "", sum(4), sum(5), sum(6), sum(7)] };
    }
}
