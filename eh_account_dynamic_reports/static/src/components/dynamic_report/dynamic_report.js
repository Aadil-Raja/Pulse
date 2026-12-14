/** @odoo-module **/

import {
    Component, onWillStart, onMounted, onWillUnmount, useState, useRef,
} from "@odoo/owl";
import { registry } from "@web/core/registry";
import { _t } from "@web/core/l10n/translation";
import { useService } from "@web/core/utils/hooks";
import { sprintf } from "@web/core/utils/strings";
import { session } from "@web/session";
import { user } from "@web/core/user";
import {
    todayStr,
    errorMessage,
    firstOfMonthStr,
    PRESET_RANGES,
    shiftDateRange,
    ACCOUNT_TYPE_CHOICES,
    reportCapabilitiesForCode,
    unsupportedOptionsForCode,
    drilldownOptionsForColumn,
    effectiveFigureType,
    isDrillableReportLine,
    lineCellHasValue,
    isNumericFigureType,
    formatCurrency,
    normalizeColumnHeaderRows,
    allocatedAnalyticScopeForColumn,
    normalizeAnalyticDrilldownPage,
    normalizePositiveIdList,
} from "./report_format";
import { EhCellEllipsis } from "./cell_ellipsis";
import {
    ROW_HEIGHT,
    OVERSCAN,
    DEFAULT_VIEWPORT_PX,
    computeFilterKeepSet,
    sliceWindow,
    variantCellRole,
} from "./report_table_logic";
import {
    loadReportTheme,
    normalizeReportTheme,
    saveReportTheme,
} from "./report_theme";

const SEARCH_DEBOUNCE_MS = 150;

const VIRTUAL_THRESHOLD = 4000;

export class EhDynamicReportViewer extends Component {
    static template = "eh_account_dynamic_reports.DynamicReportViewer";
    static components = { EhCellEllipsis };
    static props = { "*": true };

    setup() {
        this.orm = useService("orm");
        this.action = useService("action");
        this.notification = useService("notification");
        this.dialog = useService("dialog");
        this.user = user;
        this.userId = (this.user && this.user.userId) || null;
        this.database = (session && session.db) || null;

        this.bodyRef = useRef("body");

        this.ROW_HEIGHT = ROW_HEIGHT;
        this._refreshSequence = 0;

        this._childLinesSequence = 0;
        this._analyticDrilldownSequence = 0;

        const ctx = (this.props.action && this.props.action.context) || {};
        this.reportCode = ctx.report_code;

        this.state = useState({
            loading: true,

            theme: loadReportTheme(this.userId, this.database),
            error: null,
            reportId: null,
            reportName: "",
            payload: null,
            filtersExpanded: false,
            expandedLines: [],

            childLines: {},
            savedViews: [],
            currentSavedViewId: null,
            savedViewDialog: null,
            savedViewName: "",
            savedViewShared: false,

            analyticDrilldown: null,
            choices: {
                companies: [],
                journals: [],
                partners: [],
                accounts: [],
                accountTypes: ACCOUNT_TYPE_CHOICES,
                analyticPlans: [],
                analyticAccounts: [],
                currencies: [],
            },
            options: {
                date: {
                    mode: "range",
                    date_from: firstOfMonthStr(),
                    date_to: todayStr(),
                },
                company_ids: [],
                journal_ids: [],
                partner_ids: [],
                account_ids: [],
                account_type_ids: [],
                analytic_account_ids: [],
                analytic_plan_ids: [],
                posted_only: true,
                show_zero: false,
                comparison: "none",
                comparison_custom_date_from: "",
                comparison_custom_date_to: "",
                comparison_order: "descending",
                analytic_column_account_ids: [],
                analytic_column_plan_ids: [],
                presentation_currency_id: null,

                aging_interval: 30,
                aging_bucket_count: 4,
                aging_basis: "maturity",
                reconcile_state: "open",

                lazy_expand: true,

                hierarchical_groups: true,
                unfold_all: false,
                unfolded_lines: [],

                comparison_number: 1,
                horizontal_group_by: null,
                cash_flow_method: "direct",
                cash_flow_reconciled: false,

                cf_interest_paid_section: "",
                cf_dividends_paid_section: "",
            },

            annotationOpen: null,
            annotationDraft: "",

            tableQuery: "",

            scrollTop: 0,
            viewportPx: DEFAULT_VIEWPORT_PX,
        });

        onWillStart(async () => {
            await this.bootstrap();
        });

        onMounted(() => {

            this._measureViewport();
        });
        onWillUnmount(() => {
            clearTimeout(this._accountSearchTimer);
            clearTimeout(this._tableSearchTimer);

            this._refreshSequence += 1;
            this._childLinesSequence += 1;
        });
    }

    onThemeChange(theme) {
        const normalized = normalizeReportTheme(theme);
        if (!normalized || normalized === this.state.theme) {
            return;
        }
        this.state.theme = normalized;
        saveReportTheme(normalized, this.userId, this.database);
    }

    _measureViewport() {
        const el = this.bodyRef && this.bodyRef.el;
        if (el && el.clientHeight) {
            this.state.viewportPx = el.clientHeight;
        }
    }

    onBodyScroll(ev) {

        const el = (ev && ev.target) || (this.bodyRef && this.bodyRef.el);
        if (!el) return;
        this.state.scrollTop = el.scrollTop || 0;
        if (el.clientHeight) {
            this.state.viewportPx = el.clientHeight;
        }
    }

    async bootstrap() {
        if (!this.reportCode) {
            this.state.loading = false;
            this.state.error = _t("No report code was provided by this action.");
            return;
        }
        const allowed = (this.user && this.user.context
            && this.user.context.allowed_company_ids) || [];
        if (allowed.length) {
            this.state.options.company_ids = allowed.slice();
        }
        let records;
        try {
            records = await this.orm.searchRead(
                "eh.account.dynamic.report",
                [["code", "=", this.reportCode]],
                ["id", "name"],
                { limit: 1 },
            );
        } catch (exc) {

            this.state.loading = false;
            this.state.error =
                _t("You do not have access to this ERP Heritage report.");
            return;
        }
        if (!records.length) {
            this.state.loading = false;
            this.state.error = sprintf(
                _t("No registered report with code: %s"), this.reportCode,
            );
            return;
        }
        this.state.reportId = records[0].id;
        this.state.reportName = records[0].name;
        await this.loadFilterChoices();
        await this.loadSavedViews();
        await this.refresh();
    }

    async loadSavedViews() {
        try {
            const views = await this.orm.call(
                "eh.account.report.saved_view", "list_for",
                [this.reportCode],
            );
            this.state.savedViews = views || [];
        } catch (e) {
            this.state.savedViews = [];
        }
    }

    savedViewOptionDefaults() {

        return {
            journal_ids: [],
            partner_ids: [],
            account_ids: [],
            account_type_ids: [],
            analytic_account_ids: [],
            analytic_plan_ids: [],
            posted_only: true,
            show_zero: false,
            comparison: "none",
            comparison_number: 1,
            comparison_custom_date_from: "",
            comparison_custom_date_to: "",
            comparison_order: "descending",
            analytic_column_account_ids: [],
            analytic_column_plan_ids: [],
            presentation_currency_id: null,
            aging_interval: 30,
            aging_bucket_count: 4,
            aging_basis: "maturity",
            reconcile_state: "open",
            lazy_expand: true,
            hierarchical_groups: true,
            unfold_all: false,
            unfolded_lines: [],
            horizontal_group_by: null,
            cash_flow_method: "direct",
            cash_flow_reconciled: false,
            cf_interest_paid_section: "",
            cf_dividends_paid_section: "",
        };
    }

    async onSavedViewChange(event) {
        const viewId = parseInt(event.target.value, 10);
        if (!viewId) {
            this.state.currentSavedViewId = null;
            return;
        }
        try {
            const opts = await this.orm.call(
                "eh.account.report.saved_view", "load_options",
                [[viewId]],
            );
            if (opts) {
                const cur = this.state.options;
                const absentKeyDefaults = this.savedViewOptionDefaults();
                for (const [key, defaultValue] of Object.entries(
                    absentKeyDefaults,
                )) {
                    if (key in cur && !(key in opts)) {
                        cur[key] = Array.isArray(defaultValue)
                            ? [...defaultValue] : defaultValue;
                    }
                }

                for (const key of Object.keys(cur)) {
                    if (key in opts) {
                        cur[key] = opts[key];
                    }
                }
                this.state.currentSavedViewId = viewId;
                this.refresh();
            }
        } catch (e) {
            this.notification.add(
                sprintf(
                    _t("Failed to load saved view: %s"),
                    errorMessage(e),
                ),
                { type: "danger" },
            );
        }
    }

    onSaveCurrentView() {
        this.normalizeCapabilityOptions();
        this.state.savedViewDialog = "save";
        this.state.savedViewName = _t("My filters");
        this.state.savedViewShared = false;
    }

    onSavedViewNameInput(event) {
        this.state.savedViewName = event.target.value;
    }

    onSavedViewSharedToggle(event) {
        this.state.savedViewShared = !!event.target.checked;
    }

    onCloseSavedViewDialog() {
        this.state.savedViewDialog = null;
        this.state.savedViewName = "";
        this.state.savedViewShared = false;
    }

    async onConfirmSaveCurrentView() {
        const name = (this.state.savedViewName || "").trim();
        if (!name) return;
        try {
            const newId = await this.orm.call(
                "eh.account.report.saved_view", "save_view",
                [name, this.reportCode, this.state.options,
                    this.state.savedViewShared],
            );
            this.state.currentSavedViewId = newId;
            this.notification.add(
                sprintf(_t("Saved view: %s"), name), { type: "success" },
            );
            this.onCloseSavedViewDialog();
            await this.loadSavedViews();
        } catch (e) {
            this.notification.add(
                errorMessage(e), { type: "danger" },
            );
        }
    }

    onDeleteSavedView() {
        if (!this.state.currentSavedViewId) return;
        this.state.savedViewDialog = "delete";
    }

    async onConfirmDeleteSavedView() {
        if (!this.state.currentSavedViewId) return;
        try {
            await this.orm.unlink(
                "eh.account.report.saved_view",
                [this.state.currentSavedViewId],
            );
            this.state.currentSavedViewId = null;
            this.onCloseSavedViewDialog();
            await this.loadSavedViews();
        } catch (e) {
            this.notification.add(
                errorMessage(e), { type: "danger" },
            );
        }
    }

    async loadFilterChoices() {

        const [companies, journals, partners, accounts, plans, analyticAccounts, currencies] = await Promise.all([
            this.tryFetch(
                "res.company", [],
                ["id", "name", "fiscalyear_last_month", "fiscalyear_last_day"],
                { limit: 50, order: "name" },
            ),
            this.tryFetch("account.journal", [], ["id", "name", "code"], { limit: 200, order: "name" }),
            this.tryFetch(
                "res.partner",
                ["|", ["customer_rank", ">", 0],
                    ["supplier_rank", ">", 0], ["parent_id", "=", false]],
                ["id", "name"],
                { limit: 100, order: "name" },
            ),
            this.tryFetch("account.account", [], ["id", "code", "name"], { limit: 200, order: "code" }),
            this.tryFetch("account.analytic.plan", [], ["id", "name"], { limit: 50, order: "name" }),
            this.tryFetch("account.analytic.account", [], ["id", "name"], { limit: 100, order: "name" }),
            this.tryFetch("res.currency", [["active", "=", true]], ["id", "name", "symbol"], { limit: 200, order: "name" }),
        ]);
        this.state.choices.currencies = currencies || [];
        this.state.choices.companies = companies || [];
        this.state.choices.journals = (journals || []).map((j) => ({
            ...j, name: j.code ? `${j.code} ${j.name}` : j.name,
        }));
        this.state.choices.partners = partners || [];
        this.state.choices.accounts = accounts || [];
        this.state.choices.analyticPlans = plans || [];
        this.state.choices.analyticAccounts = analyticAccounts || [];
    }

    async tryFetch(model, domain, fields, opts) {

        try {
            return await this.orm.searchRead(model, domain, fields, opts);
        } catch (e) {
            return [];
        }
    }

    onAccountSearch(event) {

        const term = event.target.value;
        clearTimeout(this._accountSearchTimer);
        this._accountSearchTimer = setTimeout(() => {
            this.searchAccounts(term);
        }, 300);
    }

    async searchAccounts(rawTerm) {
        const term = (rawTerm || "").trim();
        const domain = term
            ? ["|", ["code", "ilike", term], ["name", "ilike", term]]
            : [];
        const found = await this.tryFetch(
            "account.account", domain, ["id", "code", "name"],
            { limit: 200, order: "code" },
        );

        const selected = this.state.options.account_ids || [];
        const missing = selected.filter(
            (id) => !found.some((a) => a.id === id),
        );
        let extras = [];
        if (missing.length) {
            extras = await this.tryFetch(
                "account.account", [["id", "in", missing]],
                ["id", "code", "name"], { order: "code" },
            );
        }
        this.state.choices.accounts = [...extras, ...found];
    }

    async refresh() {
        if (!this.state.reportId) {
            return;
        }
        this.normalizeCapabilityOptions();
        const sequence = ++this._refreshSequence;
        this.onCloseAnalyticDrilldown();
        this.state.loading = true;
        this.state.error = null;
        try {
            const payload = await this.orm.call(
                "eh.account.dynamic.report",
                "render",
                [[this.state.reportId], this.state.options],
            );
            if (sequence !== this._refreshSequence) return;
            this.state.payload = payload;

            this.state.childLines = {};
            this._childLinesSequence += 1;

            this.state.scrollTop = 0;
            this.state.tableQuery = "";
            if (this.bodyRef && this.bodyRef.el) {
                this.bodyRef.el.scrollTop = 0;
            }

            if (payload && Array.isArray(payload.lines)) {

                const code = this.reportCode;
                let savedState = {};
                try {
                    if (code) {
                        savedState = await this.orm.call(
                            "eh.account.report.fold.state",
                            "get_for_user",
                            [code],
                        ) || {};
                        if (sequence !== this._refreshSequence) return;
                    }
                } catch (exc) {

                    savedState = {};
                }
                const expanded = [];
                for (const line of payload.lines) {
                    if (!line.unfoldable) continue;

                    if (line.lazy) continue;
                    let isExpanded;
                    if (line.id in savedState) {
                        isExpanded = !!savedState[line.id];
                    } else if ("__default__" in savedState) {

                        isExpanded = !!savedState.__default__;
                    } else {

                        isExpanded = line.unfolded !== false;
                    }
                    if (isExpanded) expanded.push(line.id);
                }
                this.state.expandedLines = expanded;
            }
        } catch (exc) {
            if (sequence === this._refreshSequence) {
                this.state.error = errorMessage(exc);
            }
        } finally {
            if (sequence === this._refreshSequence) {
                this.state.loading = false;
            }
        }
    }

    async onRefresh() {
        await this.refresh();
    }

    async onExportXlsx() {
        if (!this.state.reportId) return;
        this.normalizeCapabilityOptions();
        try {
            const action = await this.orm.call(
                "eh.account.dynamic.report",
                "export_xlsx_attachment",
                [[this.state.reportId], this.state.options],
            );
            await this.action.doAction(action);
        } catch (exc) {
            this.notification.add(
                errorMessage(exc), { type: "danger" },
            );
        }
    }

    async onPrintPdf() {
        if (!this.state.reportId) return;
        this.normalizeCapabilityOptions();
        try {
            const action = await this.orm.call(
                "eh.account.dynamic.report",
                "export_pdf_attachment",
                [[this.state.reportId], this.state.options],
            );
            await this.action.doAction(action);
        } catch (exc) {
            this.notification.add(
                errorMessage(exc), { type: "danger" },
            );
        }
    }

    async onLineClick(line, drilldownOptions = null) {
        if (!this.state.reportId) return;
        try {
            const drillAction = await this.orm.call(
                "eh.account.dynamic.report",
                "get_drilldown_for_line",
                [[this.state.reportId], drilldownOptions || this.state.options,
                    line.id],
            );
            if (drillAction) {
                await this.action.doAction(drillAction);
            }
        } catch (exc) {
            this.notification.add(
                sprintf(
                    _t("Could not open the selected journal items: %s"),
                    errorMessage(exc),
                ),
                { type: "danger" },
            );
        }
    }

    onAmountCellClick(line, column, valueIndex = null) {

        if (!this.isDrillableLine(line)) return;
        if (allocatedAnalyticScopeForColumn(column)) {
            if (this.state.options.cash_basis) return;
            const cell = Number.isInteger(valueIndex)
                && line && Array.isArray(line.columns)
                ? line.columns[valueIndex] : null;
            const displayedAmount = cell && cell.value;
            return this.onOpenAnalyticDrilldown(
                line, column, displayedAmount,
            );
        }
        if (this.hasGlobalAnalyticRowFilters()) return;
        const options = drilldownOptionsForColumn(
            this.state.options,
            column,
            (this.state.payload && this.state.payload.meta) || {},
        );
        if (!options) return;
        return this.onLineClick(line, options);
    }

    async onOpenAnalyticDrilldown(line, column, displayedAmount) {
        const executionId = this.state.payload
            && this.state.payload.execution_id;
        if (!this.state.reportId
                || !Number.isInteger(executionId)
                || executionId < 1
                || typeof displayedAmount !== "number"
                || !Number.isFinite(displayedAmount)
                || this.state.options.cash_basis
                || !allocatedAnalyticScopeForColumn(column)
                || typeof column.expression_label !== "string"
                || !column.expression_label.trim()) {
            return;
        }

        const cleanOptions = Object.fromEntries(Object.entries(
            this.state.options,
        ).filter(([key]) => !key.startsWith("_eh_")));
        const publicOptions = {
            ...cleanOptions,
            date: { ...(cleanOptions.date || {}) },
        };
        const token = ++this._analyticDrilldownSequence;
        this.state.analyticDrilldown = {
            token,
            title: sprintf(_t("Allocated detail: %s"), line.name || ""),
            columnName: column.name || "",
            lineId: line.id,
            expressionLabel: column.expression_label,
            requestOptions: publicOptions,
            executionId,
            displayedAmount,
            pageToken: null,
            columns: [],
            rows: [],
            total: 0,
            offset: 0,
            limit: 80,
            totalCount: 0,
            hasMore: false,
            currency: null,
            scope: null,
            loading: true,
            error: null,
        };
        await this._loadAnalyticDrilldownPage(false);
    }

    async _loadAnalyticDrilldownPage(append) {
        const detail = this.state.analyticDrilldown;
        if (!detail || (detail.loading && append)) return;
        detail.loading = true;
        detail.error = null;
        const offset = append ? detail.rows.length : 0;
        try {
            const rawPage = await this.orm.call(
                "eh.account.dynamic.report",
                "get_analytic_column_drilldown_page",
                [[this.state.reportId], detail.requestOptions,
                    detail.lineId, detail.expressionLabel,
                    offset, detail.limit, detail.executionId,
                    detail.displayedAmount,
                    append ? detail.pageToken : null],
            );
            const page = normalizeAnalyticDrilldownPage(rawPage);
            if (!page) {
                throw new Error(_t("Weighted detail response was malformed."));
            }
            if (page.offset !== offset || page.limit !== detail.limit) {
                throw new Error(_t("Weighted detail page was out of sequence."));
            }
            if (append && (
                page.total_count !== detail.totalCount
                || page.total !== detail.total
                || page.page_token !== detail.pageToken
                || !detail.currency
                || page.currency.id !== detail.currency.id
            )) {
                throw new Error(_t(
                    "Weighted detail changed while paging; reopen the cell.",
                ));
            }
            if (!this.state.analyticDrilldown
                    || this.state.analyticDrilldown.token !== detail.token) {
                return;
            }
            detail.columns = page.columns;
            detail.rows = append ? [...detail.rows, ...page.rows] : page.rows;
            detail.total = page.total;
            detail.offset = page.offset;
            detail.limit = page.limit;
            detail.totalCount = page.total_count;
            detail.hasMore = page.has_more;
            detail.pageToken = page.page_token;
            detail.currency = page.currency;
            detail.scope = page.scope;
        } catch (error) {
            if (this.state.analyticDrilldown
                    && this.state.analyticDrilldown.token === detail.token) {
                detail.error = errorMessage(error);
            }
        } finally {
            if (this.state.analyticDrilldown
                    && this.state.analyticDrilldown.token === detail.token) {
                detail.loading = false;
            }
        }
    }

    onLoadMoreAnalyticDrilldown() {
        return this._loadAnalyticDrilldownPage(true);
    }

    onCloseAnalyticDrilldown() {
        this._analyticDrilldownSequence =
            (this._analyticDrilldownSequence || 0) + 1;
        if (this.state && this.state.analyticDrilldown) {
            this.state.analyticDrilldown = null;
        }
    }

    analyticDrilldownCellValue(row, column) {
        const detail = this.state.analyticDrilldown;
        const value = row && row.values && row.values[column.key];
        if (column.figure_type === "monetary") {
            return formatCurrency(
                value,
                detail && detail.currency,
                "monetary",
                ((this.user && this.user.context && this.user.context.lang)
                    || "en_US").replace("_", "-"),
            );
        }
        return value === null || value === undefined ? "" : String(value);
    }

    analyticDrilldownTotal() {
        const detail = this.state.analyticDrilldown;
        if (!detail || !detail.currency) return "";
        return formatCurrency(
            detail.total, detail.currency, "monetary",
            ((this.user && this.user.context && this.user.context.lang)
                || "en_US").replace("_", "-"),
        );
    }

    onOpenAnalyticDrilldownMove(row) {
        if (!row || !row.move_id) return;
        return this.action.doAction({
            type: "ir.actions.act_window",
            name: _t("Journal Entry"),
            res_model: "account.move",
            res_id: row.move_id,
            view_mode: "form",
            views: [[false, "form"]],
            target: "current",
        });
    }

    onInteractiveKeydown(event, callback) {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        callback();
    }

    isDrillableLine(line) {
        return isDrillableReportLine(this.reportCode, line);
    }

    isDrillableColumn(line, column) {
        if (!lineCellHasValue(line, column, this.valueColumnDefs())) {
            return false;
        }
        const allocatedScope = allocatedAnalyticScopeForColumn(column);
        if (this.state.options.cash_basis && allocatedScope) {
            return false;
        }
        if (!allocatedScope && this.hasGlobalAnalyticRowFilters()) return false;
        return this.isDrillableLine(line) && Boolean(drilldownOptionsForColumn(
            this.state.options,
            column,
            (this.state.payload && this.state.payload.meta) || {},
        ));
    }

    hasGlobalAnalyticRowFilters() {
        const options = this.state.options || {};
        return Boolean(
            (Array.isArray(options.analytic_account_ids)
                && options.analytic_account_ids.length)
            || (Array.isArray(options.analytic_plan_ids)
                && options.analytic_plan_ids.length)
        );
    }

    onToggleFilters() {
        this.state.filtersExpanded = !this.state.filtersExpanded;
    }

    onDateModeChange(event) {
        const mode = event.target.value;
        this.state.options.date.mode = mode;
        if (PRESET_RANGES[mode]) {
            const [from, to] = PRESET_RANGES[mode](this.fiscalConfig());
            this.state.options.date.date_from = from;
            this.state.options.date.date_to = to;
            this.refresh();
        } else if (mode === "as_of") {

            this.state.options.date.date_from =
                this.state.options.date.date_to;
            this.refresh();
        }
    }

    fiscalConfig() {
        const selected = (this.state.options.company_ids || [])[0];
        const company = this.state.choices.companies.find(
            (candidate) => candidate.id === selected,
        ) || this.state.choices.companies[0] || {};
        return {
            lastMonth: company.fiscalyear_last_month || 12,
            lastDay: company.fiscalyear_last_day || 31,
        };
    }

    onShiftPeriod(direction) {
        const date = this.state.options.date;
        const [from, to] = shiftDateRange(
            date.date_from, date.date_to, direction, date.mode,
        );
        date.date_from = from;
        date.date_to = to;
        this.refresh();
    }

    onDateFromChange(event) {
        this.state.options.date.date_from = event.target.value;
    }

    onDateToChange(event) {
        this.state.options.date.date_to = event.target.value;
    }

    onComparisonChange(event) {
        this.state.options.comparison = event.target.value;

        if (this.state.options.comparison === "none") {
            this.state.options.comparison_number = 1;
            this.state.options.comparison_order = "descending";
        } else if (this.state.options.comparison === "custom") {
            this.state.options.comparison_number = 1;
            if (!this.state.options.comparison_custom_date_from) {
                this.state.options.comparison_custom_date_from =
                    this.state.options.date.date_from;
            }
            if (!this.state.options.comparison_custom_date_to) {
                this.state.options.comparison_custom_date_to =
                    this.state.options.date.date_to;
            }
        }
        if (this.state.options.comparison !== "custom") {
            this.state.options.comparison_custom_date_from = "";
            this.state.options.comparison_custom_date_to = "";
        }
        this.normalizeComparisonBudgetOptions();
        this.refresh();
    }

    onComparisonCustomDateFromChange(event) {
        this.state.options.comparison_custom_date_from = event.target.value;
    }

    onComparisonCustomDateToChange(event) {
        this.state.options.comparison_custom_date_to = event.target.value;
    }

    onComparisonOrderChange(event) {
        this.state.options.comparison_order = event.target.value === "ascending"
            ? "ascending" : "descending";
        this.refresh();
    }

    reportCapabilities() {
        return reportCapabilitiesForCode(this.reportCode);
    }

    supportsComparison() {
        return this.reportCapabilities().includes("comparison");
    }

    supportsAccountTypes() {
        return this.reportCapabilities().includes("account_types");
    }

    unsupportedOptions() {
        const staticOptions = unsupportedOptionsForCode(this.reportCode);
        const fromMeta = this.state.payload
            && this.state.payload.meta
            && this.state.payload.meta.unsupported_option_keys;
        if (Array.isArray(fromMeta)) {
            return [...new Set([...staticOptions, ...fromMeta])];
        }
        return staticOptions;
    }

    supportsOption(key) {
        return !this.unsupportedOptions().includes(key);
    }

    normalizeCapabilityOptions() {

        if (!this.supportsComparison()) {
            this.state.options.comparison = "none";
            this.state.options.comparison_number = 1;
            this.state.options.comparison_custom_date_from = "";
            this.state.options.comparison_custom_date_to = "";
            this.state.options.comparison_order = "descending";
        }
        if (!this.supportsAccountTypes()) {
            this.state.options.account_type_ids = [];
        }
        for (const key of this.unsupportedOptions()) {
            const value = this.state.options[key];
            if (Array.isArray(value)) {
                this.state.options[key] = [];
            } else if (key === "show_zero") {
                this.state.options[key] = false;
            } else {
                this.state.options[key] = null;
            }
        }
        if (!this.supportsPivot()) {
            this.state.options.horizontal_group_by = null;
        }
        if (!this.supportsAnalyticColumns()) {
            this.state.options.analytic_column_account_ids = [];
            this.state.options.analytic_column_plan_ids = [];
        } else {

            const maximum = this.analyticColumnMax();
            const accounts = normalizePositiveIdList(
                this.state.options.analytic_column_account_ids,
            ).slice(0, maximum);
            const plans = normalizePositiveIdList(
                this.state.options.analytic_column_plan_ids,
            ).slice(0, Math.max(0, maximum - accounts.length));
            this.state.options.analytic_column_account_ids = accounts;
            this.state.options.analytic_column_plan_ids = plans;
        }
        this.state.options.hierarchical_groups =
            this.state.options.hierarchical_groups !== false;
        this.state.options.unfold_all =
            this.state.options.unfold_all === true;
        this.state.options.unfolded_lines = Array.isArray(
            this.state.options.unfolded_lines,
        ) ? [...new Set(this.state.options.unfolded_lines.filter(
            (lineId) => typeof lineId === "string" && lineId.trim(),
        ).map((lineId) => lineId.trim()))] : [];
        this.normalizeComparisonBudgetOptions();
        if (this.state.options.comparison === "none") {
            this.state.options.comparison_number = 1;
        }
        if (this.state.options.comparison === "custom") {
            this.state.options.comparison_number = 1;
        }
        if (this.state.options.comparison !== "custom") {
            this.state.options.comparison_custom_date_from = "";
            this.state.options.comparison_custom_date_to = "";
        }
        if (
            !["ascending", "descending"].includes(
                this.state.options.comparison_order,
            )
            || this.state.options.comparison === "none"
        ) {
            this.state.options.comparison_order = "descending";
        }
    }

    supportsNPeriod() {
        return this.reportCapabilities().includes("nperiod");
    }

    supportsPivot() {
        return this.reportCapabilities().includes("pivot");
    }

    supportsAnalyticColumns() {
        return this.reportCapabilities().includes("analytic_columns")
            && this.supportsOption("analytic_column_account_ids")
            && this.supportsOption("analytic_column_plan_ids");
    }

    analyticColumnMax() {

        return this.reportCode === "trial_balance" ? 7 : 8;
    }

    comparisonControlsAvailable() {
        return this.supportsComparison() && this.comparisonNumberMax() >= 1;
    }

    get isCashFlow() {
        return this.reportCode === "cash_flow"
            && this.reportCapabilities().includes("recon");
    }

    get pivotAvailable() {
        return this.supportsPivot()
            && (this.state.options.company_ids || []).length > 1;
    }

    onComparisonNumberChange(event) {
        const v = Number(event.target.value);

        let n = Number.isInteger(v) ? v : 1;
        if (n < 1) n = 1;
        const maximum = this.comparisonNumberMax();
        if (maximum < 1) {
            this.normalizeComparisonBudgetOptions();
            this.refresh();
            return;
        }
        if (n > maximum) n = maximum;
        this.state.options.comparison_number = n;
        this.refresh();
    }

    comparisonNumberMax() {
        const options = (this.state && this.state.options) || {};
        const analyticGroups = (
            (options.analytic_column_account_ids || []).length
            + (options.analytic_column_plan_ids || []).length
        );

        const groupsPerPeriod = analyticGroups ? analyticGroups + 1 : 1;
        const measuresPerScope = this.reportCode === "trial_balance" ? 6 : 1;
        return Math.max(
            0,
            Math.min(
                12,
                Math.floor(
                    48 / (measuresPerScope * groupsPerPeriod),
                ) - 1,
            ),
        );
    }

    normalizeComparisonBudgetOptions() {
        const options = this.state.options;
        const maximum = this.comparisonNumberMax();
        if (maximum < 1) {
            options.comparison = "none";
            options.comparison_number = 1;
            options.comparison_custom_date_from = "";
            options.comparison_custom_date_to = "";
            options.comparison_order = "descending";
            return;
        }
        const requested = Number(options.comparison_number);
        options.comparison_number = Number.isInteger(requested)
            && requested >= 1
            ? Math.min(requested, maximum)
            : 1;
    }

    onAnalyticColumnSelectChange(event, key) {
        const ids = Array.from(event.target.selectedOptions).map(
            (option) => parseInt(option.value, 10),
        ).filter(Number.isFinite);
        const otherKey = key === "analytic_column_account_ids"
            ? "analytic_column_plan_ids" : "analytic_column_account_ids";
        const maximum = this.analyticColumnMax();
        const available = Math.max(
            0, maximum - (this.state.options[otherKey] || []).length,
        );
        if (ids.length > available) {
            this.notification.add(
                sprintf(
                    _t("Select no more than %(maximum)s analytic columns."),
                    { maximum },
                ),
                { type: "warning" },
            );
        }
        this.state.options[key] = ids.slice(0, available);
        this.normalizeComparisonBudgetOptions();
        this.refresh();
    }

    onHorizontalGroupChange(event) {
        const val = event.target.value;
        this.state.options.horizontal_group_by =
            val === "company" ? "company" : null;
        this.refresh();
    }

    onCashFlowMethodChange(event) {
        const val = event.target.value;
        this.state.options.cash_flow_method =
            val === "indirect" ? "indirect" : "direct";
        this.refresh();
    }

    onCashFlowReconciledToggle(event) {

        this.state.options.cash_flow_reconciled = !!event.target.checked;
        this.refresh();
    }

    onCfInterestPaidSectionChange(event) {

        const val = event.target.value;
        this.state.options.cf_interest_paid_section =
            val === "operating" || val === "financing" ? val : "";
        this.refresh();
    }

    onCfDividendsPaidSectionChange(event) {

        const val = event.target.value;
        this.state.options.cf_dividends_paid_section =
            val === "financing" || val === "operating" ? val : "";
        this.refresh();
    }

    annotationsFor(line, col) {
        if (!line) return [];
        if (col && col.expression_label) {
            const lineCol = (line.columns || []).find(
                (c) => c.expression_label === col.expression_label);
            return (lineCol && lineCol.annotations) || [];
        }
        return (line.meta && line.meta.annotations) || [];
    }

    hasAnnotation(line, col) {
        return this.annotationsFor(line, col).length > 0;
    }

    isAnnotationOpen(line, col) {
        const open = this.state.annotationOpen;
        if (!open || !line) return false;
        const label = (col && col.expression_label) || false;
        return open.lineId === line.id && open.label === label;
    }

    onOpenAnnotation(line, col) {
        if (!line) return;
        const label = (col && col.expression_label) || false;
        if (this.isAnnotationOpen(line, col)) {
            this.state.annotationOpen = null;
            return;
        }
        this.state.annotationOpen = { lineId: line.id, label };
        this.state.annotationDraft = "";
    }

    onCloseAnnotation() {
        this.state.annotationOpen = null;
        this.state.annotationDraft = "";
    }

    onAnnotationDraftInput(event) {
        this.state.annotationDraft = event.target.value;
    }

    async onCreateAnnotation() {
        const open = this.state.annotationOpen;
        const text = (this.state.annotationDraft || "").trim();
        if (!open || !text || !this.state.reportId) return;
        try {
            await this.orm.call(
                "eh.account.dynamic.report",
                "add_annotation",
                [[this.state.reportId], open.lineId, text, open.label || false],
            );
            this.state.annotationDraft = "";

            await this.refresh();
        } catch (exc) {

            this.notification.add(
                errorMessage(exc), { type: "danger" },
            );
        }
    }

    async onDeleteAnnotation(annotationId) {
        if (!annotationId || !this.state.reportId) return;
        try {
            await this.orm.call(
                "eh.account.dynamic.report",
                "delete_annotation",
                [[this.state.reportId], annotationId],
            );
            await this.refresh();
        } catch (exc) {

            this.notification.add(
                errorMessage(exc), { type: "danger" },
            );
        }
    }

    onCurrencyChange(event) {
        const val = event.target.value;
        this.state.options.presentation_currency_id = val ? parseInt(val, 10) : null;
        this.refresh();
    }

    onPostedOnlyToggle(event) {
        this.state.options.posted_only = event.target.checked;
        this.refresh();
    }

    onShowZeroToggle(event) {
        this.state.options.show_zero = event.target.checked;
        this.refresh();
    }

    onTableSearch(event) {

        const term = event.target.value;
        clearTimeout(this._tableSearchTimer);
        this._tableSearchTimer = setTimeout(() => {
            this.state.tableQuery = term || "";
            this.state.scrollTop = 0;
            if (this.bodyRef && this.bodyRef.el) {
                this.bodyRef.el.scrollTop = 0;
            }
        }, SEARCH_DEBOUNCE_MS);
    }

    get tableFilteredIds() {
        const q = (this.state.tableQuery || "").trim().toLowerCase();
        if (!q || !this.state.payload) {
            return null;
        }

        if (this._filterCache
            && this._filterCache.payload === this.state.payload
            && this._filterCache.children === this.state.childLines
            && this._filterCache.q === q) {
            return this._filterCache.ids;
        }
        const lines = [...(this.state.payload.lines || [])];

        for (const [leafId, entry] of Object.entries(this.state.childLines || {})) {
            for (const child of (entry && entry.lines) || []) {
                lines.push(child.parent_id ? child : { ...child, parent_id: leafId });
            }
        }
        const keep = computeFilterKeepSet(lines, q);
        this._filterCache = {
            payload: this.state.payload,
            children: this.state.childLines,
            q,
            ids: keep,
        };
        return keep;
    }

    get isAged() {
        return this.reportCode === "aged_receivable"
            || this.reportCode === "aged_payable";
    }

    onAgingIntervalChange(event) {
        const v = parseInt(event.target.value, 10);
        this.state.options.aging_interval = Number.isFinite(v) && v > 0 ? v : 30;
        this.refresh();
    }

    onAgingBucketCountChange(event) {
        const v = parseInt(event.target.value, 10);
        this.state.options.aging_bucket_count =
            Number.isFinite(v) && v > 0 ? v : 4;
        this.refresh();
    }

    onAgingBasisChange(event) {
        this.state.options.aging_basis = event.target.value || "maturity";
        this.refresh();
    }

    onReconcileStateChange(event) {
        this.state.options.reconcile_state = event.target.value || "open";
        this.refresh();
    }

    onMultiSelectChange(event, key) {
        const ids = Array.from(event.target.selectedOptions).map(
            (o) => parseInt(o.value, 10),
        );
        this.state.options[key] = ids;
        this.refresh();
    }

    onMultiSelectChangeStr(event, key) {
        const codes = Array.from(event.target.selectedOptions).map((o) => o.value);
        this.state.options[key] = codes;
        this.refresh();
    }

    onClearAllFilters() {
        this.state.options.journal_ids = [];
        this.state.options.partner_ids = [];
        this.state.options.account_ids = [];
        this.state.options.account_type_ids = [];
        this.state.options.analytic_account_ids = [];
        this.state.options.analytic_plan_ids = [];
        this.state.options.analytic_column_account_ids = [];
        this.state.options.analytic_column_plan_ids = [];
        this.state.options.comparison = "none";
        this.state.options.comparison_number = 1;
        this.state.options.comparison_custom_date_from = "";
        this.state.options.comparison_custom_date_to = "";
        this.state.options.comparison_order = "descending";
        this.state.options.horizontal_group_by = null;
        this.state.options.cash_flow_method = "direct";
        this.state.options.cash_flow_reconciled = false;
        this.state.options.cf_interest_paid_section = "";
        this.state.options.cf_dividends_paid_section = "";
        this.state.options.presentation_currency_id = null;
        this.state.options.posted_only = true;
        this.state.options.show_zero = false;
        this.state.options.aging_interval = 30;
        this.state.options.aging_bucket_count = 4;
        this.state.options.aging_basis = "maturity";
        this.state.options.reconcile_state = "open";
        this.state.options.hierarchical_groups = true;
        this.state.options.unfold_all = false;
        this.state.options.unfolded_lines = [];
        this.refresh();
    }

    async openManyToManyPicker(model, optionKey, label) {

        try {
            const { SelectCreateDialog } = await odoo.loader.modules.get(
                "@web/views/view_dialogs/select_create_dialog");
            this.dialog.add(SelectCreateDialog, {
                title: sprintf(_t("Pick %s"), label),
                resModel: model,
                multiSelect: true,
                domain: [],
                noCreate: false,
                onSelected: (resIds) => {
                    if (!resIds || !resIds.length) {
                        return;
                    }
                    const merged = new Set(
                        [...(this.state.options[optionKey] || []), ...resIds]
                            .map((i) => parseInt(i, 10)),
                    );
                    const ids = Array.from(merged);
                    const bounded = optionKey.startsWith("analytic_column_");
                    const otherKey = optionKey === "analytic_column_account_ids"
                        ? "analytic_column_plan_ids"
                        : "analytic_column_account_ids";
                    const maximum = this.analyticColumnMax();
                    const available = bounded ? Math.max(
                        0, maximum
                            - (this.state.options[otherKey] || []).length,
                    ) : ids.length;
                    if (bounded && ids.length > available) {
                        this.notification.add(
                            sprintf(
                                _t("Select no more than %(maximum)s analytic columns."),
                                { maximum },
                            ),
                            { type: "warning" },
                        );
                    }
                    this.state.options[optionKey] = bounded
                        ? ids.slice(0, available) : ids;
                    if (bounded) this.normalizeComparisonBudgetOptions();
                    this.refresh();
                },
            });
        } catch (e) {
            this.notification.add(
                _t("Use the multi-select list; the full picker is unavailable."),
                { type: "warning" },
            );
        }
    }

    activeFilterCount() {
        const opts = this.state.options;
        let n = 0;
        if (this.supportsOption("journal_ids") && opts.journal_ids.length) n++;
        if (this.supportsOption("partner_ids") && opts.partner_ids.length) n++;
        if (this.supportsOption("account_ids") && opts.account_ids.length) n++;
        if (this.supportsAccountTypes()
                && (opts.account_type_ids || []).length) n++;
        if (this.supportsOption("analytic_account_ids")
                && opts.analytic_account_ids.length) n++;
        if (this.supportsOption("analytic_plan_ids")
                && opts.analytic_plan_ids.length) n++;
        if (this.supportsComparison()
                && opts.comparison && opts.comparison !== "none") n++;
        if (this.supportsComparison()
                && opts.comparison !== "none"
                && opts.comparison_number && opts.comparison_number > 1) n++;
        if (this.supportsComparison()
                && opts.comparison !== "none"
                && opts.comparison_order === "ascending") n++;
        if (this.supportsAnalyticColumns()
                && (opts.analytic_column_account_ids || []).length) n++;
        if (this.supportsAnalyticColumns()
                && (opts.analytic_column_plan_ids || []).length) n++;
        if (opts.horizontal_group_by) n++;
        if (this.isCashFlow && opts.cash_flow_method
                && opts.cash_flow_method !== "direct") n++;
        if (this.isCashFlow && opts.cash_flow_reconciled) n++;
        if (this.isAged) {
            if (opts.reconcile_state && opts.reconcile_state !== "open") n++;
            if (opts.aging_basis && opts.aging_basis !== "maturity") n++;
            if (opts.aging_interval && opts.aging_interval !== 30) n++;
            if (opts.aging_bucket_count && opts.aging_bucket_count !== 4) n++;
        }
        return n;
    }

    activeChips() {
        const chips = [];
        const opts = this.state.options;
        if (this.supportsComparison()
                && opts.comparison && opts.comparison !== "none") {
            const comparisonLabel = opts.comparison === "custom"
                ? sprintf(
                    _t("Compare: %s to %s"),
                    opts.comparison_custom_date_from || "?",
                    opts.comparison_custom_date_to || "?",
                )
                : sprintf(
                    _t("Compare: %s"), opts.comparison.replace("_", " "),
                );
            chips.push({
                label: comparisonLabel,
                key: "comparison",
            });
        }
        if (this.supportsComparison()
                && opts.comparison !== "none"
                && opts.comparison_number && opts.comparison_number > 1) {
            chips.push({
                label: sprintf(
                    _t("Comparison periods: %s"), opts.comparison_number,
                ),
                key: "comparison_number",
            });
        }
        if (this.supportsComparison()
                && opts.comparison !== "none"
                && opts.comparison_order === "ascending") {
            chips.push({
                label: _t("Period order: Oldest first"),
                key: "comparison_order",
            });
        }
        if (opts.horizontal_group_by === "company") {
            chips.push({ label: _t("Layout: By company"), key: "horizontal_group_by" });
        }
        if (this.isCashFlow && opts.cash_flow_method === "indirect") {
            chips.push({ label: _t("Method: Indirect"), key: "cash_flow_method" });
        }
        if (this.isCashFlow && opts.cash_flow_reconciled) {
            chips.push({
                label: _t("Reconciliation-accurate"),
                key: "cash_flow_reconciled",
            });
        }
        const named = [
            ["journal_ids", this.state.choices.journals, _t("Journal")],
            ["partner_ids", this.state.choices.partners, _t("Partner")],
            ["account_ids", this.state.choices.accounts, _t("Account")],
            ["analytic_plan_ids", this.state.choices.analyticPlans, _t("Analytic plan")],
            ["analytic_account_ids", this.state.choices.analyticAccounts, _t("Analytic")],
            ["analytic_column_plan_ids", this.state.choices.analyticPlans, _t("Plan column")],
            ["analytic_column_account_ids", this.state.choices.analyticAccounts, _t("Analytic column")],
        ];
        for (const [key, src, label] of named) {
            if (!this.supportsOption(key)) continue;
            for (const id of opts[key] || []) {
                const rec = src.find((r) => r.id === id);
                chips.push({
                    label: sprintf(
                        _t("%s: %s"), label,
                        rec ? (rec.code ? rec.code + " " : "") + rec.name : id,
                    ),
                    key, id,
                });
            }
        }
        for (const code of this.supportsAccountTypes()
                ? (opts.account_type_ids || []) : []) {
            const t = ACCOUNT_TYPE_CHOICES.find((x) => x.code === code);
            chips.push({
                label: sprintf(_t("Type: %s"), t ? t.label : code),
                key: "account_type_ids", id: code,
            });
        }
        if (this.isAged) {
            if (opts.reconcile_state && opts.reconcile_state !== "open") {
                chips.push({
                    label: _t("Reconcile: all (including reconciled)"),
                    key: "reconcile_state",
                });
            }
            if (opts.aging_basis && opts.aging_basis !== "maturity") {
                chips.push({ label: _t("Basis: invoice date"), key: "aging_basis" });
            }
            if (opts.aging_interval && opts.aging_interval !== 30) {
                chips.push({
                    label: sprintf(_t("Interval: %sd"), opts.aging_interval),
                    key: "aging_interval",
                });
            }
            if (opts.aging_bucket_count && opts.aging_bucket_count !== 4) {
                chips.push({
                    label: sprintf(_t("Buckets: %s"), opts.aging_bucket_count),
                    key: "aging_bucket_count",
                });
            }
        }
        return chips;
    }

    onRemoveChip(chip) {
        const agingDefaults = {
            reconcile_state: "open",
            aging_basis: "maturity",
            aging_interval: 30,
            aging_bucket_count: 4,
        };
        const ws3Defaults = {
            comparison_number: 1,
            comparison_order: "descending",
            horizontal_group_by: null,
            cash_flow_method: "direct",
            cash_flow_reconciled: false,
            cf_interest_paid_section: "",
            cf_dividends_paid_section: "",
        };
        if (chip.key === "comparison") {
            this.state.options.comparison = "none";

            this.state.options.comparison_number = 1;
            this.state.options.comparison_custom_date_from = "";
            this.state.options.comparison_custom_date_to = "";
        } else if (chip.key in ws3Defaults && chip.id === undefined) {
            this.state.options[chip.key] = ws3Defaults[chip.key];
        } else if (chip.key in agingDefaults && chip.id === undefined) {
            this.state.options[chip.key] = agingDefaults[chip.key];
        } else if (chip.id !== undefined) {
            this.state.options[chip.key] = this.state.options[chip.key].filter(
                (x) => x !== chip.id,
            );
        }
        this.refresh();
    }

    valueColumnDefs() {

        if (!this.state.payload) return [];
        return this.state.payload.columns.slice(1);
    }

    columnHeaderRows() {
        if (!this.state.payload) return null;
        return normalizeColumnHeaderRows(
            this.state.payload.columns,
            this.state.payload.column_header_rows,
        );
    }

    formatLineValue(line, valueIndex) {
        const colDef = this.valueColumnDefs()[valueIndex];
        if (!colDef) return "";
        const lineCol = line.columns ? line.columns[valueIndex] : null;
        if (!lineCol) return "";
        return formatCurrency(
            lineCol.value,
            this.state.payload.currency,
            effectiveFigureType(lineCol, colDef),
            ((this.user && this.user.context && this.user.context.lang)
                || "en_US").replace("_", "-"),
        );
    }

    _isComparisonColumn(colDef) {
        const label = colDef && colDef.expression_label;
        return label === "variance" || label === "variance_pct";
    }

    _higherIsBetter(line) {
        const meta = line && line.meta;
        if (meta && typeof meta.higher_is_better === "boolean") {
            return meta.higher_is_better;
        }
        return null;
    }

    cellClass(line, valueIndex) {
        const colDef = this.valueColumnDefs()[valueIndex];
        const classes = [];
        const lineCol = line.columns ? line.columns[valueIndex] : null;
        const figureType = effectiveFigureType(lineCol, colDef);
        const isNumeric = isNumericFigureType(figureType);
        if (isNumeric) {
            classes.push("text-end");

            classes.push("eh_dr_num");
        }
        const value = lineCol ? lineCol.value : null;
        if (!isNumeric || typeof value !== "number") {
            return classes.join(" ");
        }
        if (this._isComparisonColumn(colDef)) {

            const role = variantCellRole(value, this._higherIsBetter(line));
            const ROLE_CLASS = {
                good: "eh_dr_good", bad: "eh_dr_bad", muted: "eh_dr_muted",
            };
            if (role && ROLE_CLASS[role]) {
                classes.push(ROLE_CLASS[role]);
            }
        } else if (value < 0) {

            classes.push("eh_dr_bad");
        }
        return classes.join(" ");
    }

    rowClass(line) {
        const meta = line.meta || {};
        const classes = [];
        if (line.level === 0) classes.push("eh_dr_section_row");
        else classes.push("eh_dr_data_row");
        if (meta.kind === "section_header") classes.push("eh_dr_header");
        if (meta.kind === "section_total") classes.push("eh_dr_total");
        if (meta.kind === "balance_check") classes.push("eh_dr_check");
        if (meta.kind === "net_profit"
            || meta.kind === "net_change"
            || meta.kind === "computed_total") {
            classes.push("eh_dr_computed");
        }
        return classes.join(" ");
    }

    nameStyle(line) {
        const indentEm = (line.level || 0) * 1.5;
        return indentEm ? "padding-left: " + indentEm + "em;" : "";
    }

    isExpanded(line) {
        return this.state.expandedLines.includes(line.id);
    }

    onToggleLine(line) {
        const newlyExpanded = !this.isExpanded(line);
        if (newlyExpanded) {
            this.state.expandedLines = [
                ...this.state.expandedLines, line.id,
            ];
        } else {
            this.state.expandedLines = this.state.expandedLines.filter(
                (id) => id !== line.id,
            );
        }

        if (line.lazy && newlyExpanded && !this.state.childLines[line.id]) {
            this.loadChildren(line, 0);
        }

        this._persistFold("set_for_user", [line.id, newlyExpanded]);
    }

    _persistFold(method, args) {
        const code = this.reportCode;
        if (!code) return;
        this._foldSave = (this._foldSave || Promise.resolve())
            .then(() => this.orm.call(
                "eh.account.report.fold.state", method, [code, ...args],
            ))
            .catch(() => {});
    }

    async loadChildren(line, offset) {

        if (!this.state.reportId || !line || !line.id) return;

        const sequence = this._childLinesSequence;
        const existing = this.state.childLines[line.id] || {
            lines: [], hasMore: false, nextOffset: 0, totalCount: 0,
        };

        this.state.childLines = {
            ...this.state.childLines,
            [line.id]: { ...existing, loading: true },
        };
        try {
            const res = await this.orm.call(
                "eh.account.dynamic.report",
                "expand_line",
                [
                    [this.state.reportId], this.state.options, line.id,
                    offset || 0, null,
                ],
            );
            if (sequence !== this._childLinesSequence) return;
            const fetched = (res && res.child_lines) || [];
            const merged = offset
                ? [...existing.lines, ...fetched]
                : fetched;
            this.state.childLines = {
                ...this.state.childLines,
                [line.id]: {
                    lines: merged,
                    hasMore: !!(res && res.has_more),
                    nextOffset: (res && res.next_offset) || merged.length,
                    totalCount: (res && res.total_count) || merged.length,
                    loading: false,
                },
            };
        } catch (exc) {

            if (sequence !== this._childLinesSequence) return;

            this.state.childLines = {
                ...this.state.childLines,
                [line.id]: { ...existing, loading: false },
            };
            this.notification.add(
                sprintf(
                    _t("Could not expand this report line: %s"),
                    errorMessage(exc),
                ),
                { type: "danger" },
            );
        }
    }

    onLoadMore(line) {
        const entry = this.state.childLines[line.id];
        if (!entry || entry.loading || !entry.hasMore) return;
        this.loadChildren(line, entry.nextOffset);
    }

    hasHierarchy() {
        return !!(this.state.payload && this.state.payload.lines.some(
            (l) => l.unfoldable,
        ));
    }

    onExpandAll() {
        if (!this.state.payload) return;

        this.state.expandedLines = this.state.payload.lines
            .filter((l) => l.unfoldable && !l.lazy).map((l) => l.id);

        this._persistFold("reset_for_user", []);
    }

    onCollapseAll() {
        this.state.expandedLines = [];

        if (!this.state.payload) return;
        const states = { __default__: false };
        for (const line of this.state.payload.lines) {
            if (line.unfoldable && !line.lazy) {
                states[line.id] = false;
            }
        }
        this._persistFold("set_many_for_user", [states]);
    }

    visibleLines() {
        if (!this.state.payload) return [];

        const keepIds = this.tableFilteredIds;
        const sourceLines = keepIds
            ? this.state.payload.lines.filter((l) => keepIds.has(l.id))
            : this.state.payload.lines;

        const userExpanded = new Set(this.state.expandedLines);
        const expanded = new Set(userExpanded);
        const query = keepIds
            ? (this.state.tableQuery || "").trim().toLowerCase()
            : "";

        if (keepIds) {
            for (const id of keepIds) {
                expanded.add(id);
            }
        }
        const byId = new Map();
        for (const line of sourceLines) {
            byId.set(line.id, line);
        }
        const result = [];
        for (const line of sourceLines) {
            let parentId = line.parent_id;
            let visible = true;
            const seen = new Set();
            while (parentId) {
                if (seen.has(parentId)) break;
                seen.add(parentId);
                const parent = byId.get(parentId);

                if (parent && parent.unfoldable && !expanded.has(parentId)) {
                    visible = false;
                    break;
                }
                parentId = parent ? parent.parent_id : null;
            }
            if (visible) {
                result.push(line);

                const entry = line.lazy ? this.state.childLines[line.id] : null;
                const userOpen = !!line.lazy && userExpanded.has(line.id);
                const searchOpen = !userOpen && !!keepIds && !!entry
                    && !!entry.lines && entry.lines.length > 0;
                if (userOpen || searchOpen) {
                    if (entry && entry.lines && entry.lines.length) {
                        for (const child of entry.lines) {
                            const keep = userOpen
                                ? !keepIds || keepIds.has(child.id)
                                : (child.name || "").toLowerCase().includes(query);
                            if (keep) {
                                result.push(child);
                            }
                        }
                    }
                }
                if (userOpen) {
                    if (entry && (entry.hasMore || entry.loading)) {
                        result.push(this._loadMoreSentinel(line, entry));
                    } else if (!entry || entry.loading === undefined) {

                        result.push(this._loadMoreSentinel(line, {
                            loading: true, hasMore: false,
                        }));
                    }
                }
            }
        }
        return result;
    }

    _loadMoreSentinel(line, entry) {

        return {
            id: "loadmore-" + line.id,
            name: "",
            level: (line.level || 0) + 1,
            parent_id: line.id,
            columns: [],
            unfoldable: false,
            meta: {
                kind: "load_more",
                parent_line_id: line.id,
                loading: !!entry.loading,
                has_more: !!entry.hasMore,
                total_count: entry.totalCount || 0,
            },
        };
    }

    onSentinelClick(line) {

        const meta = line.meta || {};
        const parentId = meta.parent_line_id;
        if (!parentId || !this.state.payload) return;
        const parent = this.state.payload.lines.find((l) => l.id === parentId);
        if (parent) {
            this.onLoadMore(parent);
        }
    }

    _computeWindow() {
        const visible = this.visibleLines();

        if (visible.length <= VIRTUAL_THRESHOLD) {
            return {
                lines: visible, total: visible.length,
                startIndex: 0, topPad: 0, bottomPad: 0,
            };
        }

        return sliceWindow(visible, {
            rowHeight: ROW_HEIGHT,
            overscan: OVERSCAN,
            scrollTop: this.state.scrollTop || 0,
            viewportPx: this.state.viewportPx || DEFAULT_VIEWPORT_PX,
        });
    }

    windowedLines() {

        this._window = this._computeWindow();
        return this._window.lines;
    }

    get windowTopPad() {
        return (this._window && this._window.topPad) || 0;
    }

    get windowBottomPad() {
        return (this._window && this._window.bottomPad) || 0;
    }

    get rowHeight() {
        return ROW_HEIGHT;
    }

    get visibleCount() {
        if (!this.state.payload) return 0;
        const payloadIds = new Set(
            (this.state.payload.lines || []).map((l) => l.id),
        );
        return this.visibleLines().filter((l) => payloadIds.has(l.id)).length;
    }

    get totalRowCount() {
        return (this.state.payload && this.state.payload.lines
            && this.state.payload.lines.length) || 0;
    }

    get searchHasNoMatch() {
        const q = (this.state.tableQuery || "").trim();
        if (!q) return false;
        const ids = this.tableFilteredIds;
        return !!ids && ids.size === 0;
    }
}

registry.category("actions").add(
    "eh_account_dynamic_report", EhDynamicReportViewer,
);
