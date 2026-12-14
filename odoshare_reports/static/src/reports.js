import { compatOrm } from "./compat";
import { Component, onWillStart, useState } from "@odoo/owl";
import { user } from "@web/core/user";
import { standardActionServiceProps } from "@web/webclient/actions/action_service";
import { registry } from "@web/core/registry";
import { Dropdown } from "@web/core/dropdown/dropdown";
import { DropdownItem } from "@web/core/dropdown/dropdown_item";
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
import { SECTION_DEFS } from "./report_defs";
import { ReportView, loadVatTags, hasVat, vatItemsDomain, readVat, exportTableExcel, exportTablePdf, SALES, PURCHASES, REFUND_TYPES } from "./report_view";

const { DateTime } = luxon;

const TEXTS = {
    ar: {
        title: "التقارير",
        subtitle: "ضريبة القيمة المضافة حسب الأرباع",
        home: "الرئيسية",
        dashboardTitle: "لوحة التقارير",
        returnToFile: "الإقرار المطلوب تقديمه",
        vatDueOrClaimed: "الضريبة المستحقة أو المستردة",
        status: "الحالة",
        reportsOf: (n) => (n === 1 ? "تقرير واحد" : n === 2 ? "تقريران" : n <= 10 ? `${n} تقارير` : `${n} تقريراً`),
        refresh: "تحديث",
        export: "تصدير",
        pdfPortrait: "PDF طولي",
        pdfLandscape: "PDF عرضي",
        loading: "جارٍ تحميل البيانات…",
        quarters: ["الربع الأول", "الربع الثاني", "الربع الثالث", "الربع الرابع"],
        months: ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"],
        currentTitle: "الربع الحالي",
        currentHint: "لم يحن موعد تقديم إقراره بعد — الأرقام حتى اليوم",
        untilToday: "حتى",
        dueTitle: "الربع السابق — الإقرار المطلوب تقديمه",
        dueHint: "هذا هو الإقرار الذي يُقدَّم الآن لهيئة الزكاة والضريبة والجمارك",
        deadline: "آخر موعد للتقديم",
        daysLeft: (n) => (n === 0 ? "اليوم آخر يوم" : n === 1 ? "باقي يوم واحد" : n === 2 ? "باقي يومان" : `باقي ${n} يوم`),
        overdue: "انتهى موعد التقديم",
        olderTitle: "الأرباع السابقة",
        quarter: "الربع",
        period: "الفترة",
        totalSales: "إجمالي المبيعات",
        salesTax: "ضريبة المبيعات",
        totalPurchases: "إجمالي المشتريات",
        purchTax: "ضريبة المشتريات",
        vatDue: "الضريبة المستحقة",
        vatClaimed: "الضريبة المستردة",
        noTags: "لا توجد في قاعدة البيانات شبكات ضريبة القيمة المضافة السعودية (حزمة المحاسبة السعودية l10n_sa)، فلا يمكن حساب الضريبة.",
        error: "تعذر تحميل البيانات",
        notes: "المصدر: القيود المرحّلة للشركة الحالية حسب تاريخ القيد، بعد خصم المرتجعات. اضغط على أي مبلغ لعرض قيوده.",
    },
    en: {
        title: "Reports",
        subtitle: "VAT by quarter",
        home: "Home",
        dashboardTitle: "Reports dashboard",
        returnToFile: "Return to file",
        vatDueOrClaimed: "VAT due or claimed",
        status: "Status",
        reportsOf: (n) => (n === 1 ? "1 report" : `${n} reports`),
        refresh: "Refresh",
        export: "Export",
        pdfPortrait: "PDF portrait",
        pdfLandscape: "PDF landscape",
        loading: "Loading data…",
        quarters: ["Q1", "Q2", "Q3", "Q4"],
        months: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
        currentTitle: "Current quarter",
        currentHint: "Its return is not due yet — figures up to today",
        untilToday: "up to",
        dueTitle: "Previous quarter — return to file",
        dueHint: "This is the return to file now with ZATCA",
        deadline: "Filing deadline",
        daysLeft: (n) => (n === 0 ? "Last day today" : n === 1 ? "1 day left" : `${n} days left`),
        overdue: "Filing deadline passed",
        olderTitle: "Previous quarters",
        quarter: "Quarter",
        period: "Period",
        totalSales: "Total sales",
        salesTax: "Sales VAT",
        totalPurchases: "Total purchases",
        purchTax: "Purchase VAT",
        vatDue: "VAT due",
        vatClaimed: "VAT claimed",
        noTags: "The Saudi VAT tax grids (Saudi accounting package l10n_sa) are not in the database: the VAT cannot be computed.",
        error: "The data could not be loaded",
        notes: "Source: posted journal items of the current company, by accounting date, net of returns. Click an amount to see its journal items.",
    },
};

const qIndex = (year, q) => year * 4 + (q - 1);
const fromIndex = (i) => ({ year: Math.floor(i / 4), q: (i % 4) + 1 });
const qStart = ({ year, q }) => DateTime.local(year, 3 * q - 2, 1);
const qEnd = (qq) => qStart(qq).plus({ months: 3 }).minus({ days: 1 });
const qKey = ({ year, q }) => `${year}-Q${q}`;
const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;

export class OdsReports extends Component {
    static template = "odoshare_reports.Page";
    static props = { ...standardActionServiceProps };
    static components = { ReportView, Dropdown, DropdownItem };

    setup() {
        this.orm = compatOrm(useService("orm"));
        this.action = useService("action");
        this.isArabic = (user.lang || "").startsWith("ar");
        this.t = TEXTS[this.isArabic ? "ar" : "en"];
        this.SALES = SALES;
        this.PURCHASES = PURCHASES;
        this.state = useState({
            loading: true,
            error: false,
            noTags: false,
            data: {},
            section: (this.props.action && this.props.action.context && this.props.action.context.ods_section) || false,
            report: (this.props.action && this.props.action.context && this.props.action.context.ods_report) || false,
            exporting: false,
            available: false,
        });
        for (const name of ["fmt", "netLabel", "quarterName", "openItems", "load", "goHome", "openSection", "openReport", "label", "exportHome"]) {
            this[name] = this[name].bind(this);
        }
        const ctx = (this.props.action && this.props.action.context) || {};
        this.initRange = ctx.ods_from && ctx.ods_to && this.state.report ? { from: ctx.ods_from, to: ctx.ods_to } : null;
        const only = ctx.ods_sections || null;
        this.registered = registry.category("odoshare_reports_sections").getEntries()
            .map(([key, v]) => ({ key, ...v }))
            .filter((e) => SECTION_DEFS[e.section || e.key] && (!only || only.includes(e.section || e.key)))
            .sort((a, b) => (a.sequence || 100) - (b.sequence || 100));
        this.hasHome = this.registered.some((e) => (e.section || e.key) === "vat");
        onWillStart(() => Promise.all([this.hasHome ? this.load() : Promise.resolve((this.state.loading = false)), this.loadAvailable()]));
    }

    get currentReportDef() {
        const def = this.currentReport;
        if (!def || !this.initRange) {
            return def;
        }
        if (!this._initDef || this._initDef.key !== def.key) {
            this._initDef = { ...def, ods_from: this.initRange.from, ods_to: this.initRange.to };
        }
        return this._initDef;
    }

    get today() {
        return DateTime.local().startOf("day");
    }
    get currentQuarter() {
        const d = this.today;
        return { year: d.year, q: Math.ceil(d.month / 3) };
    }
    shift(qq, n) {
        return fromIndex(qIndex(qq.year, qq.q) + n);
    }
    get previousQuarter() {
        return this.shift(this.currentQuarter, -1);
    }
    get olderQuarters() {
        return [-2, -3, -4, -5].map((n) => this.shift(this.currentQuarter, n));
    }
    quarterName(qq) {
        return `${this.t.quarters[qq.q - 1]} ${qq.year}`;
    }
    quarterMonths(qq) {
        const m = this.t.months;
        return `${m[3 * qq.q - 3]} – ${m[3 * qq.q - 1]}`;
    }
    formatDate(d) {
        return d.toFormat("dd/MM/yyyy", { numberingSystem: "latn" });
    }
    periodLabel(qq) {
        return `${this.formatDate(qStart(qq))} – ${this.formatDate(qEnd(qq))}`;
    }
    get deadline() {
        return qEnd(this.previousQuarter).plus({ months: 1 }).endOf("month").startOf("day");
    }
    get deadlineStatus() {
        const days = Math.round(this.deadline.diff(this.today, "days").days);
        return days >= 0 ? { late: false, text: this.t.daysLeft(days) } : { late: true, text: this.t.overdue };
    }

    async load() {
        this.state.loading = true;
        this.state.error = false;
        try {
            const companyId = odsActiveCompany().id;
            this.tagInfo = await loadVatTags(this.orm);
            if (!hasVat(this.tagInfo)) {
                this.state.noTags = true;
                this.state.data = {};
                return;
            }
            this.state.noTags = false;
            const oldest = this.shift(this.currentQuarter, -5);
            const domain = [
                ["company_id", "=", companyId],
                ["date", ">=", qStart(oldest).toISODate()],
                ["date", "<=", qEnd(this.currentQuarter).toISODate()],
            ];
            const data = {};
            await readVat(this.orm, this.tagInfo, domain, ["date:quarter"], (g, line, key, value) => {
                const range = g.__range && g.__range["date:quarter"];
                if (!range) {
                    return;
                }
                const start = DateTime.fromISO(range.from);
                const qk = qKey({ year: start.year, q: Math.ceil(start.month / 3) });
                const q = (data[qk] = data[qk] || {});
                const l = (q[line] = q[line] || { base: 0, baseR: 0, tax: 0, taxR: 0 });
                l[key] += value;
            });
            this.state.data = data;
        } catch (e) {
            this.state.error = (e && e.data && e.data.message) || (e && e.message) || String(e);
        } finally {
            this.state.loading = false;
        }
    }

    get hasData() {
        return Object.keys(this.state.data).length > 0;
    }

    summary(qq) {
        const raw = this.state.data[qKey(qq)] || {};
        const total = (lines, kind) => round2(lines.reduce((acc, n) => {
            const l = raw[n] || { base: 0, baseR: 0, tax: 0, taxR: 0 };
            return acc + l[kind] + l[kind + "R"];
        }, 0));
        const salesTax = total(SALES, "tax");
        const purchTax = total(PURCHASES, "tax");
        return {
            totalSales: total(SALES, "base"),
            salesTax,
            totalPurchases: total(PURCHASES, "base"),
            purchTax,
            net: round2(salesTax - purchTax),
        };
    }

    async loadAvailable() {
        const SECTIONS = this.registered.map((e) => SECTION_DEFS[e.section || e.key]());
        const models = [...new Set(SECTIONS.flatMap((s) => [...(s.requires || []), ...s.reports.flatMap((r) => [...(r.requires || []), ...(r.model ? [r.model] : [])])]))];
        const readable = await Promise.all(models.map((m) => user.checkAccessRight(m, "read").catch(() => false)));
        const ok = new Set(models.filter((m, i) => readable[i]));
        const has = (list) => (list || []).every((m) => ok.has(m));
        const hidden = new Set();
        await Promise.all(SECTIONS.flatMap((sec) => sec.reports).map(async (r) => {
            if (r.userGroup && !(await user.hasGroup(r.userGroup))) {
                hidden.add(r.key);
            }
            if (r.requiresFields && r.model && ok.has(r.model)) {
                const fields = await this.orm.call(r.model, "fields_get", [r.requiresFields], { attributes: ["type"] }).catch(() => ({}));
                if (r.requiresFields.some((f) => !fields[f])) {
                    hidden.add(r.key);
                }
            }
        }));
        this.sections = SECTIONS.filter((s) => has(s.requires)).map((s) => ({
            ...s, reports: s.reports.filter((r) => !hidden.has(r.key) && has(r.requires) && (!r.model || ok.has(r.model))),
        })).filter((s) => s.reports.length);
        if (this.state.report) {
            const sec = this.sections.find((s) => s.reports.some((r) => r.key === this.state.report));
            if (sec) {
                this.state.section = sec.key;
            }
        }
        if (!this.hasHome && !this.state.section && this.sections.length) {
            this.state.section = this.sections[0].key;
        }
        this.state.available = true;
    }
    groupsOf(section) {
        if (!section.groups) {
            return [{ key: "all", name: false, reports: section.reports }];
        }
        return section.groups.map((g) => ({ ...g, reports: section.reports.filter((r) => r.group === g.key) })).filter((g) => g.reports.length);
    }
    label(l) {
        return l ? l[this.isArabic ? "ar" : "en"] : "";
    }
    goHome() {
        if (!this.hasHome) {
            return;
        }
        this.initRange = null;
        this.state.section = false;
        this.state.report = false;
    }
    openSection(key) {
        this.initRange = null;
        this.state.section = key;
        this.state.report = false;
    }
    openReport(key) {
        this.initRange = null;
        const s = this.currentSection;
        const r = s && s.reports.find((x) => x.key === key);
        if (r && r.kind === "action") {
            return this.action.doAction(r.action, { additionalContext: r.context || {} });
        }
        this.state.report = key;
    }
    get currentSection() {
        return (this.sections || []).find((s) => s.key === this.state.section);
    }
    get currentReport() {
        const s = this.currentSection;
        return s && s.reports.find((r) => r.key === this.state.report);
    }

    fmt(value) {
        const v = round2(value || 0);
        return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
    }
    netLabel(value) {
        return value < 0 ? this.t.vatClaimed : this.t.vatDue;
    }

    openItems(qq, lines, column, label) {
        const kind = column === "vat" ? "tax" : "base";
        const items = vatItemsDomain(this.tagInfo, lines, kind);
        if (!items) {
            return;
        }
        const domain = [
            ["company_id", "=", odsActiveCompany().id],
            ["parent_state", "=", "posted"],
            ["date", ">=", qStart(qq).toISODate()],
            ["date", "<=", qEnd(qq).toISODate()],
            ...items,
        ];
        if (column === "amount") {
            domain.push(["move_id.move_type", "not in", REFUND_TYPES]);
        } else if (column === "adjust") {
            domain.push(["move_id.move_type", "in", REFUND_TYPES]);
        }
        this.action.doAction({
            type: "ir.actions.act_window",
            name: `${this.quarterName(qq)} — ${label}`,
            res_model: "account.move.line",
            views: [[false, "list"], [false, "form"]],
            domain,
            context: { create: false, edit: false },
            target: "current",
        });
    }
    async exportHome(format, orientation) {
        const t = this.t;
        const columns = [
            { label: t.quarter, type: "text" }, { label: t.period, type: "text" }, { label: t.status, type: "text" },
            { label: t.totalSales, type: "num" }, { label: t.salesTax, type: "num" },
            { label: t.totalPurchases, type: "num" }, { label: t.purchTax, type: "num" },
            { label: t.vatDueOrClaimed, type: "num" },
        ];
        const row = (qq, note, cls) => {
            const s = this.summary(qq);
            return { level: 0, bold: !!cls, cls: cls || "", values: [this.quarterName(qq), this.quarterMonths(qq), note || "", s.totalSales, s.salesTax, s.totalPurchases, s.purchTax, s.net] };
        };
        const table = {
            columns,
            rows: [row(this.currentQuarter, t.currentTitle, "group"), row(this.previousQuarter, t.returnToFile, "group"), ...this.olderQuarters.map((qq) => row(qq))],
            totals: null,
        };
        const subtitle = [t.subtitle, odsActiveCompany().name];
        if (format === "xlsx") {
            exportTableExcel(table, t.title, subtitle.join(" | "), "");
            return;
        }
        this.state.exporting = true;
        try {
            await exportTablePdf(this.orm, this.action, table, t.title, subtitle, this.isArabic, "", orientation);
        } finally {
            this.state.exporting = false;
        }
    }
}

registry.category("actions").add("odoshare_reports", OdsReports);
