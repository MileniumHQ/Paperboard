// Unlist panels, through the operator's Cloudflare session (wrangler).
import * as p from "@clack/prompts";
import { createWranglerStorage, unlistPanels } from "../../services/origami/scripts/lib/panelPublish";
import { PANELS_INDEX_KEY, type PanelRecord } from "../../services/origami/src/panels";
import { cancelled, checkCancel, fail, ORIGAMI_URL } from "./common";

// Takes panels off the store. Their records and archives stay: installs that
// have one keep it and stop getting updates. Picked from what the registry
// lists, since a panel may no longer be under panels/.
export async function flowUnlistPanels(): Promise<void> {
    p.intro("Unlist panels");
    const storage = createWranglerStorage();
    const index = await storage.getJson<Record<string, PanelRecord>>(PANELS_INDEX_KEY);
    if (!index || typeof index !== "object") fail("The registry's panels:index is missing or unreadable.");
    const listed = Object.values(index);
    if (!listed.length) fail("The store lists no panels.");
    const pickedIds = checkCancel(
        await p.multiselect({
            message: "Which panels to take off the store?",
            options: listed.map((x) => ({ value: x.id, label: x.name, hint: `${x.id} v${x.version}` })),
            required: true,
        }),
    ) as string[];
    if (!checkCancel(await p.confirm({ message: `Take ${pickedIds.length} panel(s) off the store? Installs keep them, without updates.`, initialValue: false }))) {
        cancelled();
    }
    for (const { id } of await unlistPanels(pickedIds, { storage })) {
        p.log.success(`${id} is off the store; ${ORIGAMI_URL}/panel/${id} still serves its record.`);
    }
    p.outro("Store updated. Publishing a panel again lists it again.");
}
