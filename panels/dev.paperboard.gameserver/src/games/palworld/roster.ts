import fs from "node:fs/promises";
import path from "node:path";
import { unlessMissing } from "../../service/failures";
import { SeenPlayers } from "../../service/seenPlayers";
import type { PalworldPlayer } from "./rest";
import { t } from "../../lang";

/** A player Paperboard has seen on the server, keyed by Palworld's user id. */
export interface PalworldSeen {
    userId: string;
    name: string;
    accountName: string;
    level: number;
    lastSeen: number;
}

/** Palworld user ids, as the REST API lists them: "steam_<digits>" and the like. */
export function userId(value: unknown): string {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw new Error(t("games.palworld.roster.chooseUserId"));
    return value;
}

/**
 * The players file Paperboard keeps beside the world, and Palworld's own
 * banlist.txt, read only: Palworld derives part of each line itself, so bans
 * go through the running server.
 */
export class PalworldRoster {
    private readonly players: SeenPlayers<PalworldSeen>;
    constructor(root: string, private readonly saved: string) {
        this.players = new SeenPlayers(path.join(root, "palworld-players.json"), (p) => p.userId);
    }

    private get banFile() { return path.join(this.saved, "SaveGames", "banlist.txt"); }

    seen(): Promise<PalworldSeen[]> { return this.players.list(); }

    /** Records who is online now. */
    remember(players: readonly PalworldPlayer[], now = Date.now()): Promise<void> {
        return this.players.remember(players.map((p) => ({ userId: p.userId, name: p.name, accountName: p.accountName, level: p.level })), now);
    }

    /** The banned user ids. Palworld writes each ban as "<user id>,<its own player uid>". */
    async bans(): Promise<string[]> {
        const text = await unlessMissing(fs.readFile(this.banFile, "utf8"), "");
        return text.split(/\r?\n/).map((line) => line.split(",")[0]!.trim()).filter(Boolean);
    }
}
