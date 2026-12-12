import { t } from "../lang";
// Display formatting for identifiers the game exposes as snake_case
// (gamerules, server.properties keys). The server speaks
// `command_block_output`; the UI must not. Pure and testable — the search
// index and the rendered title both call it, so they can never disagree.

/** A length of time, from seconds: "45s", "12m", "3h 05m" or "2d 4h". */
export function durationLabel(seconds: number): string {
    const s = Math.floor(seconds);
    if (s < 60) return t("core.format.seconds", { count: s });
    const minutes = Math.floor(s / 60);
    if (minutes < 60) return t("core.format.minutes", { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t("core.format.hoursMinutes", { hours, minutes: String(minutes % 60).padStart(2, "0") });
    return t("core.format.daysHours", { days: Math.floor(hours / 24), hours: hours % 24 });
}

export function humanizeIdentifier(identifier: string): string {
    const words = String(identifier ?? "")
        .split(/[_\s]+/)
        .filter(Boolean);
    if (words.length === 0) return "";
    return words
        .map((word) =>
            word.length === 1
                ? word.toUpperCase()
                : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
        )
        .join(" ");
}
