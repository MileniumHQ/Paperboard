// A panel names the oldest Paperboard it runs on (its manifest's
// `minPaperboard`). A computer older than that doesn't install it, update to
// it or start it: Paperboard there updates first, then the panel does.
import { semverGt } from "@mileniumhq/release";
import { PAPERCRANE_VERSION } from "../system/discovery";

/**
 * Why this computer's Paperboard can't run the panel the manifest describes,
 * in words a person reads; null when it can (or the panel names no floor).
 */
export function needsNewerPaperboard(
    manifest: { id?: unknown; name?: unknown; version?: unknown; minPaperboard?: unknown },
    running: string = PAPERCRANE_VERSION,
): string | null {
    const floor = manifest.minPaperboard;
    if (typeof floor !== "string" || !semverGt(floor, running)) return null;
    const name = typeof manifest.name === "string" && manifest.name ? manifest.name : String(manifest.id);
    const release = typeof manifest.version === "string" ? `${name} ${manifest.version}` : name;
    return `${release} needs Paperboard ${floor} or newer, and this computer has ${running}. It updates once Paperboard here does.`;
}
