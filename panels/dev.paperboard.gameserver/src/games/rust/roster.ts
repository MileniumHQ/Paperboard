import path from "node:path";
import type { RustPlayer } from "./webrcon";
import { SeenPlayers } from "../../service/seenPlayers";
import { t } from "../../lang";

/** A player Paperboard has seen on the server, keyed by Steam id. */
export interface RustSeen {
    steamId: string;
    name: string;
    lastSeen: number;
}

export interface RustBan {
    steamId: string;
    /** the name the ban was made with */
    name: string;
    reason: string;
}

/** Steam ids as Rust takes them: the 17-digit number. */
export function steamId(value: unknown): string {
    if (typeof value !== "string" || !/^7656119\d{10}$/.test(value)) throw new Error(t("games.rust.roster.chooseSteamId"));
    return value;
}

/** `banlistex`, one ban a line: `1 76561198000000001 "Name" "reason" -1`. */
export function parseBanList(reply: string): RustBan[] {
    const bans: RustBan[] = [];
    for (const line of reply.split(/\r?\n/)) {
        const match = /^\d+ (7656119\d{10}) "(.*?)" "(.*)" -?\d+$/.exec(line.trim());
        if (match) bans.push({ steamId: match[1]!, name: match[2]!, reason: match[3]! });
    }
    return bans;
}

/** The server's own bans.cfg, which it writes as `banid 76561198000000001 "Name" "reason" -1` a line. */
export function parseBansCfg(text: string): RustBan[] {
    const bans: RustBan[] = [];
    for (const line of text.split(/\r?\n/)) {
        const match = /^banid (7656119\d{10}) "(.*?)" "(.*)"(?: -?\d+)?$/.exec(line.trim());
        if (match) bans.push({ steamId: match[1]!, name: match[2]!, reason: match[3]! });
    }
    return bans;
}

/** The players file Paperboard keeps in the server folder, so backups carry it. */
export class RustRoster {
    private readonly players: SeenPlayers<RustSeen>;
    constructor(root: string) {
        this.players = new SeenPlayers(path.join(root, "rust-players.json"), (p) => p.steamId);
    }

    seen(): Promise<RustSeen[]> { return this.players.list(); }

    /** Records who is online now. */
    remember(players: readonly RustPlayer[], now = Date.now()): Promise<void> {
        return this.players.remember(players.map((p) => ({ steamId: p.steamId, name: p.name })), now);
    }
}
