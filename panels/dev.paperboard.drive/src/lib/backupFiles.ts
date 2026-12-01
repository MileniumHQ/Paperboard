// A panel's backups as files: one archive each, in a folder for each thing
// the panel backs up (a game server), or at the top for a panel that backs
// itself up whole. Pure, so it's tested without a page.
import { LOCAL_LOCATION_ID } from "@mileniumhq/paperapi/protocol";
import type { BackupLocation, BackupRecord, BackupsAtLocation } from "@mileniumhq/paperapi";
import type { BackupRef } from "./contract";

/** A backup, and where it is, as the computer that was asked knows it. */
export interface KeptBackup {
    record: BackupRecord;
    location: BackupLocation;
    /** its file's path in the panel's view, and its name with the ending */
    path: string;
    name: string;
}

export interface BackedUp {
    /** the folder's path; "" for the panel as a whole */
    folder: string;
    name: string;
    backups: KeptBackup[];
}

export interface PanelBackups {
    panelId: string;
    /** the panel as a whole last, and each thing it backs up, by name */
    items: BackedUp[];
}

export const BACKUP_ENDING = ".tar.gz";
const CANT_BE_NAMED = /[/\\:*?"<>|\u0000-\u001f]/g;

const two = (n: number) => String(n).padStart(2, "0");
/** "2026-12-01 15.04": sorts as it happened, and is a name anywhere */
function stamp(iso: string): string {
    const at = new Date(iso);
    return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}.${two(at.getMinutes())}`;
}

/** What each panel has backed up, newest first, from what every location holds. */
export function panelBackups(locations: readonly BackupsAtLocation[], panelName: (id: string) => string): PanelBackups[] {
    const panels = new Map<string, Map<string | null, { record: BackupRecord; location: BackupLocation }[]>>();
    for (const { location, backups } of locations) {
        for (const record of backups) {
            const targets = panels.get(record.panelId) ?? new Map<string | null, { record: BackupRecord; location: BackupLocation }[]>();
            panels.set(record.panelId, targets);
            targets.set(record.target, [...(targets.get(record.target) ?? []), { record, location }]);
        }
    }
    return [...panels]
        .map(([panelId, targets]): PanelBackups => {
            const items = [...targets].map(([target, kept]): BackedUp => {
                kept.sort((a, b) => (a.record.createdAt < b.record.createdAt ? 1 : -1));
                const name = (target === null ? panelName(panelId) : (kept[0]!.record.name ?? target)).replace(CANT_BE_NAMED, " ").trim() || panelId;
                const folder = target === null ? "" : target;
                const taken = new Set<string>();
                // the oldest keeps the plain name: a newer one of the same minute never renames it
                const backups = [...kept]
                    .reverse()
                    .map(({ record, location }): KeptBackup => {
                        const plain = `${name} ${stamp(record.createdAt)}`;
                        let free = plain;
                        for (let n = 2; taken.has(free); n++) free = `${plain} ${n}`;
                        taken.add(free);
                        return { record, location, name: `${free}${BACKUP_ENDING}`, path: `${folder === "" ? "" : `${folder}/`}${location.id}:${record.id}` };
                    })
                    .reverse();
                return { folder, name, backups };
            });
            return { panelId, items: items.sort((a, b) => (a.folder === "" ? 1 : b.folder === "" ? -1 : a.name.localeCompare(b.name, undefined, { numeric: true }))) };
        })
        .sort((a, b) => panelName(a.panelId).localeCompare(panelName(b.panelId)));
}

/** The backups some paths of a panel's view name: files, and folders with all they hold. */
export function backupsAt(panel: PanelBackups, paths: readonly string[]): KeptBackup[] {
    return panel.items.flatMap((item) => (item.folder !== "" && paths.includes(item.folder) ? item.backups : item.backups.filter((backup) => paths.includes(backup.path))));
}

/**
 * A location that one computer named, as another names it: a computer calls
 * its own folder one thing, and every other computer's by that computer's id.
 */
export function locationAsSeen(location: Pick<BackupLocation, "id">, from: string, by: string): string {
    const id = location.id === LOCAL_LOCATION_ID ? from : location.id;
    return id === by ? LOCAL_LOCATION_ID : id;
}

/** A backup that `from` was asked of, as `by` is asked for it. */
export function backupRef({ record, location, name }: KeptBackup, from: string, by: string): BackupRef {
    return { panelId: record.panelId, target: record.target, backupId: record.id, locationId: locationAsSeen(location, from, by), name: name.slice(0, -BACKUP_ENDING.length), size: record.size };
}
