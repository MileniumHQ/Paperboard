// Adding and removing a panel as a person asked, from the shell or a block:
// every paired computer follows, since they all run the same panels.
import type { PaperCraneEngine } from "../engine/index";
import type { ExpectedPanelRelease, UninstallResult } from "../engine/panels";
import type { ProgressCallback } from "../packages/download";
import type { PanelKeeper } from "../peers/panelKeeper";
import type { Peers } from "../peers/peers";
import { problemsFor } from "../rpc/problems";
import type { PanelManifest } from "@mileniumhq/paperapi/protocol";

export interface PanelOpsParts {
    engine: PaperCraneEngine;
    peers: Peers | null;
    keeper: PanelKeeper | null;
}

/** Installs the panel here, or updates it, and the other computers get that release. */
export function installPanelHere(parts: PanelOpsParts, panelId: string, expected: ExpectedPanelRelease, progress?: ProgressCallback): Promise<PanelManifest> {
    return here(parts, panelId, expected.allowDowngrade === true, () => parts.engine.installPanel(panelId, expected, progress));
}

/**
 * Updates the panel here as the updater does: never while it runs something
 * people rely on (engine.updatePanel), which it says instead. The other
 * computers get that release.
 */
export function updatePanelHere(parts: PanelOpsParts, panelId: string, expected: ExpectedPanelRelease): Promise<PanelManifest> {
    return here(parts, panelId, false, async () => {
        const outcome = await parts.engine.updatePanel(panelId, expected);
        if ("panel" in outcome) return outcome.panel;
        const { processes } = outcome.held;
        const one = processes.length === 1;
        throw new Error(`${panelId} wasn't updated: ${processes.join(", ")} ${one ? "is" : "are"} running and ${one ? "holds" : "hold"} its updates`);
    });
}

async function here(parts: PanelOpsParts, panelId: string, downgraded: boolean, install: () => Promise<PanelManifest>): Promise<PanelManifest> {
    if (parts.keeper) return parts.keeper.installHere(panelId, downgraded, install);
    const panel = await install();
    parts.peers?.addPanel(panelId, panel.version);
    return panel;
}

/** Uninstalls the panel here, and from the other computers. */
export async function uninstallPanelHere(parts: PanelOpsParts, panelId: string, deleteData: boolean): Promise<UninstallResult> {
    await parts.keeper?.settled(panelId);
    try {
        return await parts.engine.uninstallPanel(panelId, { deleteData });
    } finally {
        // one that failed on its data is gone all the same, or the list would bring it back
        if (parts.engine.panelPlace(panelId) === null) {
            // what went wrong with it went with it
            problemsFor(parts.engine).clear(panelId);
            parts.peers?.removePanel(panelId);
        }
    }
}
