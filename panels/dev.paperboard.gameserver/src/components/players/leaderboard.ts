// The Players tab's leaderboard: what a roster can be sorted by, and how a
// player's numbers read. Offline stats come from the world's
// stats/<uuid>.json; a missing file is "no data", never a zero.
import type { PlayerStatSummaryData } from "../../core/playerStats";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { t } from "../../lang";

export type SortKey = "name" | "playtime" | "deaths" | "mobKills" | "playerKills" | "blocksMined" | "distance";

export const SORT_KEYS: readonly SortKey[] = ["name", "playtime", "deaths", "mobKills", "playerKills", "blocksMined", "distance"];

/** what a roster can be sorted by is called */
export function sortLabel(key: SortKey): string {
    switch (key) {
        case "name":
            return t("players.leaderboard.sort.name");
        case "playtime":
            return t("players.leaderboard.sort.playtime");
        case "deaths":
            return t("players.leaderboard.sort.deaths");
        case "mobKills":
            return t("players.leaderboard.sort.mobKills");
        case "playerKills":
            return t("players.leaderboard.sort.playerKills");
        case "blocksMined":
            return t("players.leaderboard.sort.blocksMined");
        case "distance":
            return t("players.leaderboard.sort.distance");
    }
}

const STAT_FIELDS: Record<Exclude<SortKey, "name" | "playtime">, keyof PlayerStatSummaryData> = {
    deaths: "deaths",
    mobKills: "mobKills",
    playerKills: "playerKills",
    blocksMined: "blocksMined",
    distance: "distanceCm",
};

interface Ranked {
    name: string;
    stats: PlayerStatSummaryData | null;
}

export function formatPlaytime(seconds: number | undefined): string {
    if (seconds === undefined) return t("players.leaderboard.unknown");
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return hours > 0 ? t("players.leaderboard.hoursMinutes", { hours: String(hours), minutes: String(minutes) }) : t("players.leaderboard.minutes", { minutes: String(minutes) });
}

export function formatDistance(cm: number): string {
    const meters = cm / 100;
    if (meters >= 1000) return t("players.leaderboard.kilometers", { km: new Intl.NumberFormat(currentLanguage(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(meters / 1000) });
    return t("players.leaderboard.meters", { m: String(Math.round(meters)) });
}

/** seconds played from the world's stats file; undefined without one */
export function playtimeSeconds(player: Ranked): number | undefined {
    return player.stats ? Math.floor(player.stats.playTimeTicks / 20) : undefined;
}

/** highest first for stats, alphabetical for names */
export function sortPlayers<P extends Ranked>(players: readonly P[], key: SortKey): P[] {
    const list = players.slice();
    if (key === "name") return list.sort((a, b) => a.name.localeCompare(b.name));
    const field = key === "playtime" ? "playTimeTicks" : STAT_FIELDS[key];
    return list.sort((a, b) => (b.stats?.[field] ?? 0) - (a.stats?.[field] ?? 0));
}
