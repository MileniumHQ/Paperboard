// What the shared list says of a backup location: "location/" and its id,
// and how it is reached. Never what signs in to it: each computer keeps that
// in its own vault, and gets it from one that has it (backups/locations.ts).
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { parseLocation, type StoredLocation } from "../backups/config";

const PREFIX = "location/";

export const locationKey = (id: string): string => PREFIX + id;
export const isLocationLine = (line: SharedLine): boolean => line.key.startsWith(PREFIX);

/** the location a line says; null when it makes none */
export function locationIn(line: SharedLine): StoredLocation | null {
    const location = parseLocation(line.value);
    return location && locationKey(location.id) === line.key ? location : null;
}
