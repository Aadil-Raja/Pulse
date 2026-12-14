/** @odoo-module **/

import { Component, onError, onMounted, onWillStart, onWillUnmount, useState } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { _t } from "@web/core/l10n/translation";
import { sprintf } from "@web/core/utils/strings";

import { Sparkline } from "./sparkline";
import { KpiTile } from "./kpi_tile";

const REFRESH_INTERVAL_MS = 60_000;

export function shouldRunSilentRefresh(hidden, inFlight) {
    return !hidden && !inFlight;
}

export function customPeriodValidationError(dateFrom, dateTo) {
    if (!dateFrom || !dateTo) {
        return _t("Select both a start date and an end date.");
    }

    if (dateFrom > dateTo) {
        return _t("The start date must be on or before the end date.");
    }
    return null;
}

export class EhDashboard extends Component {
    static template = "eh_account_dashboard.Dashboard";
    static components = { Sparkline, KpiTile };
    static props = {
        action: { type: Object, optional: true },
        actionId: { type: [Number, Boolean], optional: true },
        className: { type: String, optional: true },
        globalState: { type: Object, optional: true },
        updateActionState: { type: Function, optional: true },
        "*": { optional: true },
    };

    setup() {
        this.orm = useService("orm");
        this.action = useService("action");
        this.notification = useService("notification");

        this.state = useState({
            snapshot: null,
            loading: true,
            error: null,
            recordId: null,
            periodMode: null,
            customDateFrom: "",
            customDateTo: "",
            customEditing: false,
        });

        this._intervalHandle = null;
        this._snapshotInFlight = false;
        this._onVisibilityChange = () => this._handleVisibilityChange();
        this.labels = Object.freeze({
            cashPosition: _t("Cash position"),
            receivables: _t("Receivables"),
            payables: _t("Payables"),
            revenue: _t("Revenue"),
            expense: _t("Expense"),
            netResult: _t("Net result"),
            pendingApprovals: _t("Pending approvals"),
            activeCollections: _t("Active collections"),
            activeBudgets: _t("Active budgets"),
            creditLimitSignals: _t("Credit-limit signals"),
            sepaDormancy: _t("SEPA dormancy"),
            periodClose: _t("Period close"),
            yearEndRuns: _t("Year-end runs"),
            fxRevaluation: _t("FX revaluation"),
            viewCashEntries: _t("View cash entries"),
            openReceivables: _t("Open receivables"),
            openPayables: _t("Open payables"),
            viewEntries: _t("View entries"),
            reviewQueue: _t("Review queue"),
            openWorkbench: _t("Open workbench"),
            viewBudgets: _t("View budgets"),
            overrideLog: _t("Override log"),
            reviewMandates: _t("Review mandates"),
            openRuns: _t("Open runs"),
            mandatesIdle: _t("Mandates idle over 33 months"),
            runsInProgress: _t("Runs in progress"),
            openOrUnposted: _t("Open or unposted"),
            computedUnposted: _t("Computed but unposted"),
        });

        onWillStart(async () => {
            await this._resolveRecordId();
            await this._loadSnapshot();
        });

        onMounted(() => {
            document.addEventListener(
                "visibilitychange", this._onVisibilityChange,
            );
            this._startAutoRefresh();
        });

        onWillUnmount(() => {
            document.removeEventListener(
                "visibilitychange", this._onVisibilityChange,
            );
            this._stopAutoRefresh();
        });

        onError((error) => {
            const cause = error?.cause || error;
            const message =
                cause?.data?.message
                || cause?.message
                || (typeof cause === "string" ? cause : "")
                || _t("The dashboard hit an unexpected error.");

            console.error("[eh_account_dashboard] render error:", error);
            this.state.error = message;
            this.state.loading = false;
        });
    }

    _startAutoRefresh() {
        if (this._intervalHandle || document.hidden) {
            return;
        }
        this._intervalHandle = window.setInterval(() => {
            if (shouldRunSilentRefresh(
                document.hidden, this._snapshotInFlight,
            )) {
                this._loadSnapshot({ silent: true });
            }
        }, REFRESH_INTERVAL_MS);
    }

    _stopAutoRefresh() {
        if (!this._intervalHandle) {
            return;
        }
        window.clearInterval(this._intervalHandle);
        this._intervalHandle = null;
    }

    _handleVisibilityChange() {
        if (document.hidden) {
            this._stopAutoRefresh();
            return;
        }
        this._startAutoRefresh();
        if (shouldRunSilentRefresh(false, this._snapshotInFlight)) {
            this._loadSnapshot({ silent: true });
        }
    }

    async _resolveRecordId() {
        const ctxId = this.props.action?.context?.eh_dashboard_id;
        if (ctxId) {
            this.state.recordId = ctxId;
            return;
        }
        const action = await this.orm.call(
            "eh.account.dashboard",
            "open_for_current_user",
            [],
        );
        const ctx = action?.context || {};
        if (ctx.eh_dashboard_id) {
            this.state.recordId = ctx.eh_dashboard_id;
        }
    }

    async _loadSnapshot({ silent = false } = {}) {
        if (
            this._snapshotInFlight
            || (silent && document.hidden)
        ) {
            return;
        }
        if (!this.state.recordId) {
            this.state.error = _t("No dashboard record available.");
            this.state.loading = false;
            return;
        }
        if (!silent) {
            this.state.loading = true;
        }
        this._snapshotInFlight = true;
        try {
            const snapshot = await this.orm.call(
                "eh.account.dashboard",
                "get_dashboard_snapshot",
                [[this.state.recordId]],
            );
            this.state.snapshot = snapshot;
            if (!this.state.customEditing) {
                this._syncPeriodControls(snapshot);
            }
            this.state.error = null;
        } catch (err) {
            this.state.error = err?.message?.message || _t("Failed to load dashboard.");
        } finally {
            this._snapshotInFlight = false;
            this.state.loading = false;
        }
    }

    onClickRefresh() {
        this._loadSnapshot();
    }

    get cashTrend() {
        const series = this.state.snapshot?.cash_trend;
        return Array.isArray(series) ? series : [];
    }

    get revenueTrend() {
        const series = this.state.snapshot?.revenue_trend;
        return Array.isArray(series) ? series : [];
    }

    get expenseTrend() {
        const series = this.state.snapshot?.expense_trend;
        return Array.isArray(series) ? series : [];
    }

    deltaProps(key, { higherIsBetter = true } = {}) {
        const block = this.state.snapshot?.deltas?.[key];
        if (!block) return {};
        const props = {
            delta: block.delta,
            deltaLabel: this.formatMoney(block.delta),
            higherIsBetter,
        };

        if (block.pct !== null && block.pct !== undefined) {
            props.deltaPct = block.pct;
        }
        return props;
    }

    async onChangePeriod(ev) {
        const mode = ev.target.value;
        this.state.periodMode = mode;
        if (mode === "custom") {
            const period = this.state.snapshot?.period || {};
            this.state.customDateFrom = period.date_from || "";
            this.state.customDateTo = period.date_to || "";
            this.state.customEditing = true;
            return;
        }
        this.state.customEditing = false;
        await this._writePeriod({ mode });
    }

    onCustomDateFrom(ev) {
        this.state.customDateFrom = ev.target.value;
    }

    onCustomDateTo(ev) {
        this.state.customDateTo = ev.target.value;
    }

    async onApplyCustomPeriod() {
        const error = customPeriodValidationError(
            this.state.customDateFrom,
            this.state.customDateTo,
        );
        if (error) {
            this.notification.add(error, { type: "warning" });
            return;
        }
        await this._writePeriod({
            mode: "custom",
            date_from: this.state.customDateFrom,
            date_to: this.state.customDateTo,
        });
    }

    async onTogglePosted(ev) {
        const mode = this.state.periodMode
            || this.state.snapshot?.period?.mode
            || "mtd";
        if (mode === "custom") {
            const error = customPeriodValidationError(
                this.state.customDateFrom,
                this.state.customDateTo,
            );
            if (error) {
                this.notification.add(error, { type: "warning" });
                ev.target.checked = !!this.state.snapshot?.period?.posted_only;
                return;
            }
        }
        await this._writePeriod({
            mode,
            date_from: mode === "custom" ? this.state.customDateFrom : null,
            date_to: mode === "custom" ? this.state.customDateTo : null,
            posted_only: ev.target.checked,
        });
    }

    _syncPeriodControls(snapshot) {
        const period = snapshot?.period || {};
        this.state.periodMode = period.mode || "mtd";
        this.state.customDateFrom = period.date_from || "";
        this.state.customDateTo = period.date_to || "";
    }

    async _writePeriod({ mode, date_from = null, date_to = null, posted_only }) {
        if (!this.state.recordId) return;
        const args = [
            [this.state.recordId],
            mode || "mtd",
            date_from || false,
            date_to || false,
            posted_only !== undefined
                ? posted_only
                : !!this.state.snapshot?.period?.posted_only,
        ];
        try {
            const snapshot = await this.orm.call(
                "eh.account.dashboard",
                "update_period",
                args,
            );
            this.state.snapshot = snapshot;
            this.state.customEditing = false;
            this._syncPeriodControls(snapshot);
            this.state.error = null;
        } catch (err) {
            this.notification.add(
                err?.message?.message || _t("Could not update period."),
                { type: "danger" },
            );
        }
    }

    async onClickDrilldown(methodName) {
        if (!this.state.recordId || !methodName) return;
        try {
            const action = await this.orm.call(
                "eh.account.dashboard",
                methodName,
                [[this.state.recordId]],
            );
            if (!action) {
                this.notification.add(
                    _t("This drill-down is not available: the related module is not installed."),
                    { type: "warning" },
                );
                return;
            }
            await this.action.doAction(action);
        } catch (err) {
            const detail = err?.data?.message
                || err?.data?.name
                || err?.message?.message
                || err?.message
                || _t("Drill-down failed.");
            this.notification.add(detail, { type: "danger" });
        }
    }

    formatMoney(value) {
        const snap = this.state.snapshot;
        if (!snap) return "";
        const currency = snap.currency || {};
        const decimals = Number.isInteger(currency.decimal_places)
            ? currency.decimal_places
            : 2;
        const num = Number(value || 0).toLocaleString(undefined, {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals,
        });
        const symbol = currency.symbol || "";
        if (currency.position === "before") {
            return `${symbol}${num}`;
        }
        return `${num} ${symbol}`.trim();
    }

    formatInt(value) {
        return Number(value || 0).toLocaleString();
    }

    cashAccountSecondary(count) {
        return sprintf(_t("%s cash account(s)"), this.formatInt(count));
    }

    receivableSecondary(liquidity) {
        if (!liquidity.receivable_overdue) {
            return _t("Nothing overdue");
        }
        return sprintf(
            _t("Overdue %s · oldest %s days"),
            this.formatMoney(liquidity.receivable_overdue),
            this.formatInt(liquidity.receivable_days_overdue_max),
        );
    }

    payableSecondary(liquidity) {
        return liquidity.payable_overdue
            ? sprintf(
                _t("Overdue %s"),
                this.formatMoney(liquidity.payable_overdue),
            )
            : _t("Nothing overdue");
    }

    pendingApprovalSecondary(count) {
        return count ? _t("Awaiting a decision") : _t("Queue is clear");
    }

    collectionsSecondary(total) {
        return sprintf(_t("Total overdue %s"), this.formatMoney(total));
    }

    budgetSecondary(overrunCount) {
        return overrunCount
            ? sprintf(_t("%s in overrun"), this.formatInt(overrunCount))
            : _t("All within budget");
    }

    creditOverrideSecondary(count) {
        return sprintf(
            _t("%s overrides / 30 days"), this.formatInt(count),
        );
    }

    netStatus(value) {
        if (!value) return "eh_dash_status_neutral";
        return value >= 0 ? "eh_dash_status_ok" : "eh_dash_status_danger";
    }

    get controlsBadgeClass() {
        const total = this.state.snapshot?.controls?.total || 0;
        if (!total) return "eh_dash_status_ok";
        return total > 5 ? "eh_dash_status_danger" : "eh_dash_status_warn";
    }

    get attentionItems() {
        const s = this.state.snapshot;
        if (!s) return [];
        const docs = s.documents || {};
        const bank = s.bank_ops || {};
        const integ = s.integrity || {};
        const row = (count, def) => ({
            ...def,
            count: count || 0,
            tone: count ? def.activeTone : "neutral",
        });
        return [
            row(docs.late_invoice_count, {
                key: "late_invoices",
                label: _t("Overdue customer invoices"),
                sub: _t("Posted, past due, unpaid"),
                icon: "fa-exclamation-circle",
                activeTone: "danger",
                drill: "action_drilldown_late_invoices",
            }),
            row(docs.late_bill_count, {
                key: "late_bills",
                label: _t("Overdue vendor bills"),
                sub: _t("Posted, past due, unpaid"),
                icon: "fa-exclamation-circle",
                activeTone: "warn",
                drill: "action_drilldown_late_bills",
            }),
            row(bank.to_reconcile_count, {
                key: "to_reconcile",
                label: _t("Statement lines to reconcile"),
                sub: _t("Bank lines awaiting a match"),
                icon: "fa-random",
                activeTone: "info",
                drill: "action_drilldown_to_reconcile",
            }),
            row(bank.to_check_count, {
                key: "to_check",
                label: _t("Entries to review"),
                sub: _t("Posted but unverified"),
                icon: "fa-check-square-o",
                activeTone: "info",
                drill: "action_drilldown_to_check",
            }),
            row(docs.draft_invoice_count, {
                key: "draft_invoices",
                label: _t("Draft customer invoices"),
                sub: _t("Billing backlog to confirm"),
                icon: "fa-file-text-o",
                activeTone: "warn",
                drill: "action_drilldown_draft_invoices",
            }),
            row(docs.draft_bill_count, {
                key: "draft_bills",
                label: _t("Draft vendor bills"),
                sub: _t("Entry backlog to confirm"),
                icon: "fa-file-text-o",
                activeTone: "warn",
                drill: "action_drilldown_draft_bills",
            }),
            row(integ.sequence_hole_count, {
                key: "sequence_holes",
                label: _t("Sequence gaps"),
                sub: _t("Missing numbers in posted journals"),
                icon: "fa-unlink",
                activeTone: "warn",
                drill: null,
            }),
            row(integ.unhashed_entry_count, {
                key: "unhashed",
                label: _t("Unsecured entries"),
                sub: _t("Posted without an inalterable hash"),
                icon: "fa-shield",
                activeTone: "warn",
                drill: null,
            }),
        ];
    }

    get attentionOutstanding() {
        return this.attentionItems.filter((i) => i.count > 0).length;
    }

    get ratioCategories() {
        const block = this.state.snapshot?.ratios;
        if (!block || !block.available) return [];
        return Array.isArray(block.categories) ? block.categories : [];
    }

    get ratioProvenanceItems() {
        const flags = this.state.snapshot?.ratios?.flags;
        if (!flags) return [];
        const interest = {
            tag: _t("Interest: IAS 7 account tag"),
            heuristic: _t("Interest: name heuristic"),
            none: _t("Interest: no account detected"),
        };
        const tax = {
            heuristic: _t("Income tax: name heuristic"),
            none: _t("Income tax: no account detected"),
        };
        return [
            {
                key: "interest",
                label: interest[flags.interest_source] || interest.none,
                tone: flags.interest_source === "tag" ? "ok"
                    : (flags.interest_source === "heuristic" ? "warn" : "neutral"),
            },
            {
                key: "tax",
                label: tax[flags.tax_source] || tax.none,
                tone: flags.tax_source === "heuristic" ? "warn" : "neutral",
            },
            {
                key: "inventory",
                label: flags.inventory_detected
                    ? _t("Inventory: name heuristic")
                    : _t("Inventory: no account detected"),
                tone: flags.inventory_detected ? "warn" : "neutral",
            },
        ];
    }

    ratioStatusClass(ratio) {
        switch (ratio.status) {
            case "ok":
                return "eh_dash_status_ok";
            case "warn":
                return "eh_dash_status_warn";
            case "info":
                return "eh_dash_status_info";
            default:
                return "eh_dash_status_neutral";
        }
    }

    formatRatioValue(ratio) {
        if (ratio.value === null || ratio.value === undefined) {
            return _t("n/a");
        }
        const num = Number(ratio.value).toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
        if (ratio.format === "pct") return `${num}%`;
        if (ratio.format === "days") return sprintf(_t("%s days"), num);
        return `${num}x`;
    }

    ratioDeltaLabel(ratio) {
        if (ratio.delta_pct === null || ratio.delta_pct === undefined) {
            return "";
        }
        const sign = ratio.delta_pct > 0 ? "+" : "";
        return sprintf(_t("%s vs prior"), `${sign}${ratio.delta_pct}%`);
    }
}

registry.category("actions").add("eh_account_dashboard.board", EhDashboard);
