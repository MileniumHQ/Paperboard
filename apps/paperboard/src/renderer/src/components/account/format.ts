// Money, dates and names as the person's language writes them: Cloud sends
// numbers and codes, never words.
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import type { CloudBillingEvent, CloudPlanFeatureKey, CloudPlanId, CloudSessionKind, McpScope } from "@mileniumhq/paperapi/cloud";
import { t } from "../../../../shared/lang";

export function formatMoney(cents: number, currency = "USD"): string {
    return new Intl.NumberFormat(currentLanguage(), { style: "currency", currency }).format(cents / 100);
}

export function formatDate(at: number): string {
    return new Intl.DateTimeFormat(currentLanguage(), { dateStyle: "medium" }).format(at);
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 365 * 24 * 60 * 60_000],
    ["month", 30 * 24 * 60 * 60_000],
    ["week", 7 * 24 * 60 * 60_000],
    ["day", 24 * 60 * 60_000],
    ["hour", 60 * 60_000],
    ["minute", 60_000],
];

/** "3 days ago", "in 2 weeks"; "now" within a minute */
export function formatRelative(at: number, now = Date.now()): string {
    const diff = at - now;
    const format = new Intl.RelativeTimeFormat(currentLanguage(), { numeric: "auto" });
    for (const [unit, size] of UNITS) {
        if (Math.abs(diff) >= size) return format.format(Math.round(diff / size), unit);
    }
    return format.format(0, "second");
}

export function planName(id: CloudPlanId): string {
    switch (id) {
        case "starter":
            return t("account.plans.starter");
        case "plus":
            return t("account.plans.plus");
        case "pro":
            return t("account.plans.pro");
    }
}

export function planFeature(key: CloudPlanFeatureKey): string {
    switch (key) {
        case "remote_access":
            return t("account.features.remoteAccess");
        case "mesh_sync":
            return t("account.features.meshSync");
        case "mcp_access":
            return t("account.features.mcp");
        case "http_tunnels_3":
            return t("account.features.httpTunnels", { count: 3 });
        case "http_tunnels_5":
            return t("account.features.httpTunnels", { count: 5 });
        case "http_tunnels_10":
            return t("account.features.httpTunnels", { count: 10 });
        case "full_tunnels":
            return t("account.features.fullTunnels");
        case "backup_storage_100gb":
            return t("account.features.backupStorage", { size: 100 });
        case "backup_storage_500gb":
            return t("account.features.backupStorage", { size: 500 });
        case "higher_bandwidth":
            return t("account.features.bandwidth");
    }
}

export function sessionKindName(kind: CloudSessionKind): string {
    switch (kind) {
        case "browser":
            return t("account.sessions.browser");
        case "desktop":
            return t("account.sessions.desktop");
        case "mobile":
            return t("account.sessions.mobile");
        case "recovery":
            return t("account.sessions.recovery");
    }
}

export function sessionKindIcon(kind: CloudSessionKind): string {
    switch (kind) {
        case "browser":
            return "language";
        case "desktop":
            return "computer";
        case "mobile":
            return "smartphone";
        case "recovery":
            return "mail_lock";
    }
}

export function scopeName(scope: McpScope): string {
    switch (scope) {
        case "discover":
            return t("account.scopes.discover");
        case "read":
            return t("account.scopes.read");
        case "run":
            return t("account.scopes.run");
        case "run_dangerous":
            return t("account.scopes.runDangerous");
    }
}

export function scopeHint(scope: McpScope): string {
    switch (scope) {
        case "discover":
            return t("account.scopes.discoverHint");
        case "read":
            return t("account.scopes.readHint");
        case "run":
            return t("account.scopes.runHint");
        case "run_dangerous":
            return t("account.scopes.runDangerousHint");
    }
}

/** one line of billing history */
export function billingEventTitle(event: CloudBillingEvent): string {
    const plan = event.planId ? planName(event.planId) : "";
    switch (event.kind) {
        case "subscribed":
            return t("account.history.subscribed", { plan });
        case "plan_changed":
            return event.previousPlanId
                ? t("account.history.planChangedFrom", { from: planName(event.previousPlanId), plan })
                : t("account.history.planChanged", { plan });
        case "renewal_cancelled":
            return t("account.history.renewalCancelled");
        case "renewal_resumed":
            return t("account.history.renewalResumed");
        case "cancelled_immediately":
            return t("account.history.cancelledNow");
        case "payment_succeeded":
            return t("account.history.paid");
        case "payment_failed":
            return t("account.history.paymentFailed");
        case "dispute_opened":
            return t("account.history.disputeOpened");
        case "dispute_resolved":
            return t("account.history.disputeResolved");
        case "refunded":
            return t("account.history.refunded");
        case "payment_method_updated":
            return t("account.history.methodUpdated");
    }
}

export function billingEventIcon(event: CloudBillingEvent): string {
    switch (event.kind) {
        case "payment_failed":
        case "dispute_opened":
            return "error";
        case "refunded":
            return "undo";
        case "payment_method_updated":
            return "credit_card";
        case "renewal_cancelled":
        case "cancelled_immediately":
            return "event_busy";
        case "payment_succeeded":
            return "receipt_long";
        default:
            return "workspace_premium";
    }
}

/** "A, B and C" */
export function joinNames(names: readonly string[]): string {
    if (names.length <= 1) return names[0] ?? "";
    return t("common.listAnd", { items: names.slice(0, -1).join(t("common.listSeparator")), last: names[names.length - 1]! });
}
