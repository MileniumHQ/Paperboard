// Looking for files and folders by name in places of this computer: what is
// nearer the top comes first, and is told as it's found.
import path from "node:path";
import type { DriveEntry } from "./contract";
import type { Drive } from "./drive";

/** More than anyone looks through: a search stops there and says so. */
export const FOUND_MAX = 1000;
const TOLD_EVERY_MS = 150;

export interface SearchIn {
    place: string;
    drive: Drive;
    /** the folder it begins in; "" is the place's top */
    folder: string;
}

/** The words of a query, as names are looked through for them. */
export const wordsOf = (query: string) => query.normalize("NFC").toLowerCase().split(/\s+/).filter(Boolean);
export const matches = (name: string, words: readonly string[]) => {
    const said = name.normalize("NFC").toLowerCase();
    return words.every((word) => said.includes(word));
};

/** Whether there was more than it tells. */
export async function search(query: string, places: readonly SearchIn[], onFound: (place: string, entries: DriveEntry[]) => void, signal: AbortSignal): Promise<boolean> {
    const words = wordsOf(query);
    if (words.length === 0) return false;
    // a place inside another is looked through once, as itself
    const tops = new Set(places.map(({ drive }) => path.resolve(drive.root)));
    let left = FOUND_MAX;
    for (const { place, drive, folder } of places) {
        let found: DriveEntry[] = [];
        let toldAt = Date.now();
        const tell = () => {
            if (found.length > 0) onFound(place, found);
            found = [];
            toldAt = Date.now();
        };
        let level = [folder];
        while (level.length > 0) {
            const next: string[] = [];
            for (const at of level) {
                if (signal.aborted) return false;
                for (const { path: rel, name, folder: isFolder } of await drive.names(at)) {
                    if (isFolder && !tops.has(path.resolve(drive.root, rel))) next.push(rel);
                    if (!matches(name, words)) continue;
                    if (left-- <= 0) return tell(), true;
                    // quiet: what went, or can't be looked at, isn't found
                    const entry = await drive.stat(rel).catch(() => null);
                    if (entry) found.push(entry);
                }
                if (Date.now() - toldAt > TOLD_EVERY_MS) tell();
            }
            level = next;
        }
        tell();
    }
    return false;
}
