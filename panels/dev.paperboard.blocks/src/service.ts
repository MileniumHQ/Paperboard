// The Blocks panel's service: it keeps the projects and their flows, listens
// for the events the switched-on projects start from, keeps their schedules
// and their Data, and runs them, whether or not a window is open (runtime.ts). The page edits one project's flows
// at a time and shows the run log this service keeps.
import { blockSecret, blocksApi, config, definePanelService, readBlockSecret, releaseBlockSecrets, secretsApi } from "@mileniumhq/paperapi";
import { createRuntime } from "./runtime";
import { PANEL_ID, blocksContract } from "./panel";

const runtime = createRuntime({
    storage: {
        get: (path) => config.get<unknown>(PANEL_ID, path),
        set: async (value, path) => {
            await config.set(value, PANEL_ID, path);
        },
    },
    blocks: blocksApi,
    handle: blocksApi.panel(PANEL_ID),
    secrets: {
        get: async (name) => (await secretsApi.get(name, PANEL_ID)).value,
        names: () => secretsApi.list(PANEL_ID),
        forget: async (name) => void (await secretsApi.delete(name, PANEL_ID)),
        keep: blockSecret,
        read: readBlockSecret,
        release: releaseBlockSecrets,
    },
});

export default definePanelService({
    contract: blocksContract,
    calls: runtime.calls,
    onInit: (ctx) => runtime.init(ctx.setState, (saved) => ctx.emit("saved", saved), ctx.keyed.progress),
    beforeBackup: (_ctx, { target }) => runtime.backup.beforeBackup(target),
    afterBackup: () => runtime.backup.resume(),
    beforeRestore: (_ctx, { target }) => runtime.backup.beforeRestore(target),
    afterRestore: (_ctx, ended) => (ended.ok ? runtime.backup.restored() : runtime.backup.resume()),
});
