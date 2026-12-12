// What Drive's Home widgets work out from the service's answers: each disk's
// space once, and how a time reads in a list.
import type { Place } from "./contract";
import { t } from "../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

export interface DiskSpace {
    id: string;
    name: string;
    free: number;
    total: number;
}

// the place that names a disk: Drive's own folder, then the disk itself, then a folder linked from it
const RANK: Record<Place["kind"], number> = { own: 0, disk: 1, folder: 2 };

/**
 * Every disk the places are on, once: places on one disk share its space,
 * so a folder linked from Drive's own disk doesn't count it twice. Places
 * that aren't there, or whose space isn't read yet, are left out.
 */
export function diskSpace(places: readonly Place[]): DiskSpace[] {
    const byDisk = new Map<string, Place>();
    for (const place of places) {
        if (!place.available || place.free === undefined || !place.total) continue;
        const disk = place.volume ?? place.id;
        const known = byDisk.get(disk);
        if (!known || RANK[place.kind] < RANK[known.kind]) byDisk.set(disk, place);
    }
    return [...byDisk.values()]
        .sort((a, b) => RANK[a.kind] - RANK[b.kind])
        .map((place) => ({ id: place.id, name: place.name, free: place.free!, total: place.total! }));
}

/** How full a disk is: under 80% is fine, then filling up, and full from 90%. */
export function fullness(disk: Pick<DiskSpace, "free" | "total">): "ok" | "filling" | "full" {
    const used = (disk.total - disk.free) / disk.total;
    return used >= 0.9 ? "full" : used >= 0.8 ? "filling" : "ok";
}

/** A time in a list: the time of day today, "Yesterday", or the date. */
export function whenLabel(at: number, now: number): string {
    const day = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
    const days = Math.round((day(now) - day(at)) / 86_400_000);
    if (days <= 0) return new Date(at).toLocaleTimeString(currentLanguage(), { hour: "numeric", minute: "2-digit" });
    if (days === 1) return t("widget.yesterday");
    const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
    return new Date(at).toLocaleDateString(currentLanguage(), sameYear ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
}
