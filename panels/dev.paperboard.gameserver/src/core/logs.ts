import { t } from "../lang";
// Log-file helpers for the Logs tab. Pure and testable: the file-name
// boundary and the text tailing are the parts that must not be wrong.

const LOG_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.log(?:\.gz)?$/;

// a log name is one safe file, never a path: no separators, no traversal
export function isLogFileName(name: unknown): name is string {
    return (
        typeof name === "string" &&
        name.length <= 128 &&
        LOG_FILE_RE.test(name) &&
        !name.includes("..")
    );
}

// keep only the most recent `max` characters so a long session's log cannot
// blow up the bridge frame; the end is the useful part
export function tailChars(
    text: string,
    max: number,
): { text: string; truncated: boolean } {
    if (max <= 0 || text.length <= max) {
        return { text: max <= 0 ? "" : text, truncated: text.length > max };
    }
    return { text: text.slice(text.length - max), truncated: true };
}

const monthNames = () => [
    t("core.logs.month.jan"), t("core.logs.month.feb"), t("core.logs.month.mar"), t("core.logs.month.apr"), t("core.logs.month.may"), t("core.logs.month.jun"),
    t("core.logs.month.jul"), t("core.logs.month.aug"), t("core.logs.month.sep"), t("core.logs.month.oct"), t("core.logs.month.nov"), t("core.logs.month.dec"),
];

// the user reads logs by when they happened, not by what the file is named
export function formatLogDate(epochMs: number): string {
    const date = new Date(epochMs);
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return t("core.logs.date", {
        month: monthNames()[date.getMonth()]!,
        day: String(date.getDate()),
        year: String(date.getFullYear()),
        time: `${hours}:${minutes}`,
    });
}

export function logLabel(name: string, mtimeMs: number): string {
    return name === "latest.log" ? t("core.logs.currentSession") : formatLogDate(mtimeMs);
}
