// Reading saved flows: what the page sends and what config holds are both
// checked here, so a broken file is refused with its reason, never half-run.
import { isRecord } from "@mileniumhq/paperapi";
import type { SavedFlows } from "../panel";
import { t } from "../lang";

export function readFlows(raw: unknown): SavedFlows {
    if (!isRecord(raw)) throw new Error(t("savedFlows.notObject"));
    const { workspace, schemas } = raw;
    if (!isRecord(workspace)) throw new Error(t("savedFlows.noWorkspace"));
    if (workspace.blocks !== undefined) {
        if (!isRecord(workspace.blocks) || !Array.isArray(workspace.blocks.blocks)) throw new Error(t("savedFlows.blocksNotList"));
        for (const block of workspace.blocks.blocks) {
            if (!isRecord(block) || typeof block.type !== "string" || typeof block.id !== "string") throw new Error(t("savedFlows.blockNoType"));
        }
    }
    if (workspace.variables !== undefined && !Array.isArray(workspace.variables)) throw new Error(t("savedFlows.variablesNotList"));
    if (!isRecord(schemas)) throw new Error(t("savedFlows.noSchemas"));
    for (const [type, entry] of Object.entries(schemas)) {
        if (!isRecord(entry) || typeof entry.panelId !== "string" || typeof entry.entry !== "string" || !isRecord(entry.schema)) {
            throw new Error(t("savedFlows.brokenSchema", { type }));
        }
    }
    return { workspace: workspace as SavedFlows["workspace"], schemas: schemas as SavedFlows["schemas"] };
}
