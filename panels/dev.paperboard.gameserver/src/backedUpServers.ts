// The servers a computer reaches backups of, whichever computer they ran on:
// what New server's From a Backup offers, and the block that does the same.
import type { BackupLocation, BackupRecord, BackupsAtLocation } from "@mileniumhq/paperapi";

export interface KeptBackup {
    record: BackupRecord;
    location: BackupLocation;
}

export interface BackedUpServer {
    /** its computer and its id: two computers can have servers of the same id */
    key: string;
    /** what it was called when last backed up */
    name: string;
    /** its id on its computer */
    id: string;
    computer: { id: string; name: string };
    /** newest first, and never none */
    backups: KeptBackup[];
}

/** The server whose backup was made last comes first. A backup from before v0.5 doesn't say what it is of, so it is nobody's here. */
export function backedUpServers(locations: readonly BackupsAtLocation[]): BackedUpServer[] {
    const kept = locations
        .flatMap(({ location, backups }) => backups.map((record): KeptBackup => ({ record, location })))
        .sort((a, b) => Date.parse(b.record.createdAt) - Date.parse(a.record.createdAt));
    const servers = new Map<string, BackedUpServer>();
    for (const backup of kept) {
        const { computer, target, name } = backup.record;
        if (computer === null || target === null || name === null) continue;
        const key = JSON.stringify([computer.id, target]);
        const server = servers.get(key);
        if (server) server.backups.push(backup);
        else servers.set(key, { key, name, id: target, computer, backups: [backup] });
    }
    return [...servers.values()];
}
