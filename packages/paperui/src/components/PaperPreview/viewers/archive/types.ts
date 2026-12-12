// What every archive format lists the same way, so one view shows them all.

export interface ArchiveEntry {
    /** the path inside the archive; a folder's may end with a slash */
    name: string;
    folder: boolean;
    /** the size once unpacked */
    size: number;
    /** when it was last changed, as the archive stored it (a zip has no zone: the writer's own clock) */
    modified: Date | null;
    encrypted: boolean;
    /** where a link points, for an entry that is one */
    link?: string;
}

export interface ArchiveListing {
    /** the first entries, in the archive's order */
    entries: ArchiveEntry[];
    /** how many entries the archive holds in all; null when there are more than are shown and counting them would mean unpacking the rest */
    total: number | null;
}

/** The most entries a listing keeps. */
export const ARCHIVE_LISTING_ENTRIES = 1000;
