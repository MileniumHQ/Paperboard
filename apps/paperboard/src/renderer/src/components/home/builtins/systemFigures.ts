// What the Disk, Network and Uptime widgets show, from a usage report. Pure,
// so the rules are tested without a computer: a server too old to report a
// figure and a computer that can't measure it are different messages, and
// neither is ever drawn as zero.
import type { UsageReport } from "@mileniumhq/paperapi";
import { formatBytes } from "@mileniumhq/paperui";
import type { ComputerInfo } from "../../../lib/shell";
import type { UsageState } from "./usageStore";
import { t } from "../../../../../shared/lang";

export type Figure<T> =
    | { kind: "loading" }
    | { kind: "ready"; value: T }
    /** the reading failed, or this computer can't measure it */
    | { kind: "unavailable"; message: string; retry: boolean };

type Measured = "disk" | "network" | "uptimeSeconds";

const couldntReport = (key: Measured, computerName: string): string =>
    ({
        disk: t("widgets.couldntReportDisk", { name: computerName }),
        network: t("widgets.couldntReportNetwork", { name: computerName }),
        uptimeSeconds: t("widgets.couldntReportUptime", { name: computerName }),
    })[key];

export function figureOf<K extends Measured>(
    state: UsageState,
    key: K,
    computerName: string,
): Figure<NonNullable<UsageReport[K]>> {
    if (state.kind === "loading") return { kind: "loading" };
    if (state.kind === "unavailable") return { kind: "unavailable", message: state.message, retry: true };
    const value = state.report[key];
    if (value === undefined) {
        return { kind: "unavailable", message: t("widgets.updateServer", { name: computerName }), retry: false };
    }
    if (value === null) return { kind: "unavailable", message: couldntReport(key, computerName), retry: true };
    return { kind: "ready", value: value as NonNullable<UsageReport[K]> };
}

/** 1.2 MB/s; under a kilobyte a second is shown as such, not as 0 */
export function formatRate(bytesPerSecond: number): string {
    return t("widgets.rate", { size: formatBytes(Math.max(0, bytesPerSecond)) });
}

/** The two largest units that matter: "3 d 4 h", "5 h 12 min", "8 min". */
export function formatUptime(seconds: number): string {
    const minutes = Math.floor(Math.max(0, seconds) / 60);
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    const mins = minutes % 60;
    if (days > 0) return t("widgets.uptimeDays", { days, hours });
    if (hours > 0) return t("widgets.uptimeHours", { hours, minutes: mins });
    return t("widgets.uptimeMinutes", { minutes: mins });
}

export type PanelRunState = "running" | "stopped" | "no-service" | "unknown";

/**
 * A panel is running when the daemon's ownership ledger has live processes
 * for it, stopped when it has a service and none, and has no state to show
 * when it runs no service. Without a usage report, it is unknown, not stopped.
 */
export function panelRunState(hasService: boolean, liveOwners: ReadonlySet<string> | null, panelId: string): PanelRunState {
    if (!hasService) return "no-service";
    if (!liveOwners) return "unknown";
    return liveOwners.has(panelId) ? "running" : "stopped";
}

/**
 * Whether a widget names the computer it shows: one of another computer's,
 * once there is more than one. This computer's go without saying, so its
 * titles fit their tiles.
 */
export function namesComputer(computers: readonly ComputerInfo[], computerId: string): boolean {
    return computers.length > 1 && !computers.find((c) => c.id === computerId)?.isLocal;
}

/**
 * A widget's title, naming its computer when it isn't this one
 * (namesComputer). A one-cell tile has room for the name alone: it names
 * the computer under its figure instead (oneCellCaption).
 */
export function widgetTitle(name: string, props: { showComputer: boolean; computerName: string; size: { w: number } }): string {
    return props.showComputer && props.size.w > 1 ? t("widgets.titleOn", { name, computer: props.computerName }) : name;
}

/** What a one-cell tile says under its figure: its computer when it names one (namesComputer), else `own`. */
export function oneCellCaption(own: string | undefined, props: { showComputer: boolean; computerName: string }): string | undefined {
    return props.showComputer ? props.computerName : own;
}

/**
 * A one-cell tile has no room for a Retry button under its message: while
 * its figure can be tried again, the whole tile is the button.
 */
export function retryTile(oneCell: boolean, canRetry: boolean, retry: () => void): { onPress?: () => void; pressLabel?: string } {
    return oneCell && canRetry ? { onPress: retry, pressLabel: t("common.retry") } : {};
}
