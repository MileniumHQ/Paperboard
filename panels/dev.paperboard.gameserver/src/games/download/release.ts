import { t } from "../../lang";
/**
 * A release a game downloads from its publisher rather than through Steam,
 * pinned in the game's catalog: where it is on the game's endpoint, and the
 * size and SHA-256 the download must match. Releases are added to a catalog
 * by hand, never learned from the download being installed.
 */
export interface PinnedRelease {
    version: string;
    /** where it is on the endpoint the game downloads from */
    path: string;
    size: number;
    sha256: string;
}

/** The pinned release of this version, or why there is none. */
export function pinnedRelease<R extends PinnedRelease>(releases: readonly R[], version: string, name: string): R {
    const release = releases.find((r) => r.version === version);
    if (!release) throw new Error(t("games.download.release.notVerified", { name, version }));
    return release;
}
