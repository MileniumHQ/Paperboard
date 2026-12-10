import fs from "node:fs/promises";
import path from "node:path";
import { SerialQueue } from "@mileniumhq/paperapi";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import { unlessMissing } from "./failures";

// read-modify-write of one file at a time: two joins at once must not drop a sighting
const queues = new Map<string, SerialQueue>();
function serial<T>(file: string, work: () => Promise<T>): Promise<T> {
    let queue = queues.get(file);
    if (!queue) queues.set(file, (queue = new SerialQueue()));
    return queue.run(work);
}

/**
 * The players Paperboard has seen on a server, a JSON list in the server's
 * folder so backups carry it. Each is one entry by `key`, such as their
 * platform id, with when they were last seen.
 */
export class SeenPlayers<T extends { lastSeen: number }> {
    constructor(private readonly file: string, private readonly key: (player: Omit<T, "lastSeen">) => string) {}

    /** Waits for any sighting still being written. */
    list(): Promise<T[]> {
        return serial(this.file, () => this.read());
    }

    private async read(): Promise<T[]> {
        const text = await unlessMissing(fs.readFile(this.file, "utf8"), null);
        if (text === null) return [];
        const parsed: unknown = JSON.parse(text);
        if (!Array.isArray(parsed) || parsed.some((p) => typeof p?.lastSeen !== "number")) {
            throw new Error(`${path.basename(this.file)} is damaged; fix or remove it in Files`);
        }
        return parsed as T[];
    }

    /** Records players as seen now; what a sighting doesn't name is kept from the last. */
    remember(players: readonly Omit<T, "lastSeen">[], now = Date.now()): Promise<void> {
        if (players.length === 0) return Promise.resolve();
        return this.change((byKey) => {
            for (const player of players) {
                const key = this.key(player);
                const named = Object.fromEntries(Object.entries(player).filter(([, value]) => value !== undefined));
                byKey.set(key, { ...byKey.get(key), ...named, lastSeen: now } as T);
            }
        });
    }

    /** Changes the players, by key, in one write. */
    change(edit: (byKey: Map<string, T>) => void): Promise<void> {
        return serial(this.file, async () => {
            const byKey = new Map((await this.read()).map((player) => [this.key(player), player]));
            edit(byKey);
            await writeFileAtomic(this.file, `${JSON.stringify([...byKey.values()], null, 2)}\n`);
        });
    }
}
