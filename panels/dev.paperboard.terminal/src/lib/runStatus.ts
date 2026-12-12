// How a saved command's last run reads, in the panel and on Home. Pure, so
// the wording is tested once: only an observed exit says "Exited", only exit
// code 0 is shown as success, and a timeout never passes as an exit code.
import type { CommandRun } from "./contract";
import { t } from "../lang";

export type RunTone = "idle" | "running" | "success" | "danger" | "warning";

export interface RunStatus {
    /** One line: "Exit 0 · 2m ago". */
    text: string;
    /** The outcome alone, for a widget's stat: "Exit 0". */
    value: string;
    /** When it happened, or why it failed: "2m ago". */
    caption: string;
    tone: RunTone;
    /** Longer form for a tooltip / accessible label. */
    detail: string;
}

function formatAgo(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    if (seconds < 10) return t("runStatus.justNow");
    if (seconds < 60) return t("runStatus.secondsAgo", { seconds });
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return t("runStatus.minutesAgo", { minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t("runStatus.hoursAgo", { hours });
    return t("runStatus.daysAgo", { days: Math.floor(hours / 24) });
}

export function describeRun(run: CommandRun | undefined, now: number): RunStatus {
    if (!run) {
        const notRun = t("runStatus.notRunYet");
        return { text: notRun, value: notRun, caption: t("runStatus.pressRun"), tone: "idle", detail: t("runStatus.notRunYetDetail") };
    }
    switch (run.state) {
        case "running": {
            const ago = formatAgo(now - run.startedAt);
            const running = t("runStatus.running");
            return { text: running, value: running, caption: t("runStatus.startedCaption", { ago }), tone: "running", detail: t("runStatus.startedDetail", { ago }) };
        }
        case "exited": {
            const ago = formatAgo(now - run.endedAt);
            const code = String(run.exitCode);
            return {
                text: t("runStatus.exitLine", { code, ago }),
                value: t("runStatus.exit", { code }),
                caption: ago,
                tone: run.exitCode === 0 ? "success" : "danger",
                detail: t("runStatus.exitDetail", { code, ago }),
            };
        }
        case "timed-out": {
            const ago = formatAgo(now - run.endedAt);
            return { text: t("runStatus.timedOutLine", { ago }), value: t("runStatus.timedOut"), caption: ago, tone: "warning", detail: t("runStatus.timedOutDetail", { ago }) };
        }
        case "stopped": {
            const ago = formatAgo(now - run.endedAt);
            return { text: t("runStatus.stoppedLine", { ago }), value: t("runStatus.stopped"), caption: ago, tone: "warning", detail: t("runStatus.stoppedDetail", { ago }) };
        }
        case "failed": {
            const ago = formatAgo(now - run.endedAt);
            return { text: t("runStatus.failedLine", { ago }), value: t("runStatus.failed"), caption: run.error, tone: "danger", detail: run.error };
        }
    }
}

// A press that fails (refused spawn, already running, the cap) never becomes
// a run: the store restores the run the press started from. Its error stands
// until the command's run differs from that one, so an unrelated state push
// cannot erase the failure, while a newer run or the blocking run settling does.
export function runErrorStands(pressedFrom: CommandRun | undefined, current: CommandRun | undefined): boolean {
    if (!pressedFrom || !current) return pressedFrom === current;
    return pressedFrom.startedAt === current.startedAt && pressedFrom.state === current.state;
}
