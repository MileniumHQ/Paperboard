// The release an installed panel can update to, as the registry has it. This
// server's own updater (selfUpdate.ts) and the Update Panel block both ask it,
// so they never disagree about what has an update.
import { semverGt } from "@mileniumhq/release";
import { needsNewerPaperboard } from "../panels/panelNeeds";
import { fetchRegistryRecord } from "./registryRecord";

export interface PanelRelease {
    version: string;
    /** the checksum the registry names; the install refuses a release without one */
    sha256: string | undefined;
    /** why this computer's Paperboard can't run it yet; null when it can */
    waits: string | null;
}

/** The registry's newer release of the panel, or null when it has none (or never had the panel). */
export async function newerPanelRelease(registryUrl: string, id: string, version: string): Promise<PanelRelease | null> {
    let record: Record<string, any> | null;
    try {
        record = (await fetchRegistryRecord(`${registryUrl}/panel/${encodeURIComponent(id)}.json`)) as Record<string, any> | null;
    } catch (err) {
        // a panel the registry never had (one made on this computer) has no updates
        if ((err as { status?: unknown }).status === 404) return null;
        throw err;
    }
    if (record?.id !== id || typeof record.version !== "string" || !semverGt(record.version, version)) return null;
    return {
        version: record.version,
        sha256: typeof record.sha256 === "string" ? record.sha256 : undefined,
        waits: needsNewerPaperboard({ ...(record.manifest ?? {}), id, name: record.name, version: record.version }),
    };
}
