import type { RpcContext } from "./context";
import { ErrorCode } from "../core/protocol";
import { Refusal } from "./errors";
import { rpcModule } from "./dispatch";
import { resourcePanelId } from "../security/principal";
import { problemsFor } from "./problems";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import type { DownloadProgressPayload } from "../packages/download";

function ownPanel(requested: string, ctx: RpcContext): string {
    return resourcePanelId(ctx.callerPanelId(), requested)!;
}

// a failure of the operation itself is answered as what failed, with no code
async function failedAs<T>(what: string, run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (err) {
        throw new Refusal(`${what} failed: ${errorMessage(err)}`);
    }
}

export const panelsRpc = rpcModule({
    "panel:list": async (_, ctx) => ({ ...(await ctx.engine.listPanels()), missing: ctx.keeper?.failures() ?? [] }),
    // control-plane readout for the shell tray; a scoped panel token must
    // not learn the whole machine's service count
    "service:count": (_, ctx) => ({ running: ctx.engine.runningServiceCount() }),
    "panel:install": async ({ panelId, version, sha256, downloadId, allowDowngrade, ifUnused }, ctx) => {
        // installing a panel is a host action, never panel equipment. The
        // daemon resolves the release and its bytes from its own registry;
        // any downloadUrl sent is ignored.
        const expected = { allowDowngrade: allowDowngrade === true, version, sha256 };
        const progress = downloadId ? (payload: DownloadProgressPayload) => ctx.sendEvent("progress", { ...payload, downloadId }) : undefined;
        // ifUnused (the updater): a panel running something people rely on
        // (important or long running) is held, and the reply names those
        // processes; anything else it runs is stopped for the install and
        // started again by the panel
        if (ifUnused) {
            // another computer's app already updated it
            const current = (await ctx.engine.listPanels()).panels.find((panel) => panel.id === panelId);
            if (current && version !== undefined && current.version === version) return { panel: current };
            const processes = ctx.engine.panelWorkloads(panelId);
            const holding = processes.filter((processId) => ctx.engine.holdsUpdates(processId));
            if (holding.length > 0) return { held: { processes: holding } };
            if (processes.length > 0) {
                const { installed, failures } = await ctx.engine.updateInUse({ panels: [{ id: panelId, expected }] }, (_target, payload) => progress?.(payload));
                const failure = failures[`panel:${panelId}`];
                if (failure) throw new Error(failure);
                return { panel: installed[0] };
            }
        }
        await ctx.keeper?.settled(panelId);
        // an update never brings back a panel that was removed meanwhile, here or elsewhere
        if (ifUnused && ctx.engine.panelPlace(panelId) === null) throw new Refusal(`${panelId} was removed from this computer`, ErrorCode.NOT_FOUND);
        const panel = await ctx.engine.installPanel(panelId, expected, progress);
        if (!ifUnused) ctx.peers?.addPanel(panelId);
        return { panel };
    },
    // Stop and update: stops what the updates wait for, then installs
    // every panel and swaps in every staged package
    "update:inUse": async ({ panels, packages, downloadId }, ctx) => {
        const { installed, failures } = await ctx.engine.updateInUse(
            { panels: (panels ?? []).map(({ id, version, sha256 }) => ({ id, expected: { version, sha256 } })), packages: packages ?? [] },
            downloadId ? (target, payload) => ctx.sendEvent("progress", { ...payload, target, downloadId }) : undefined,
        );
        return { panels: installed, failures };
    },
    "panel:uninstall": ({ panelId, deleteData }, ctx) => {
        const owned = ownPanel(panelId, ctx);
        return failedAs("Uninstall", async () => {
            await ctx.keeper?.settled(owned);
            try {
                return { success: true, ...(await ctx.engine.uninstallPanel(owned, { deleteData: deleteData === true })) };
            } finally {
                // one that failed on its data is gone all the same, or the list would bring it back
                if (ctx.engine.panelPlace(owned) === null) {
                    // what went wrong with it went with it
                    problemsFor(ctx.engine).clear(owned);
                    ctx.peers?.removePanel(owned);
                }
            }
        });
    },
    "panel:setEnabled": ({ panelId, enabled, stop }, ctx) =>
        failedAs(enabled ? "Enabling it" : "Disabling it", () => ctx.engine.setPanelEnabled(panelId, enabled, stop === true)),
    "panel:restartService": ({ panelId }, ctx) => {
        const owned = ownPanel(panelId, ctx);
        return failedAs("Restart", async () => ({ restarted: await ctx.engine.restartPanelService(owned) }));
    },
    "config:get": async ({ id, path }, ctx) => ({ data: await ctx.engine.getConfig(ownPanel(id, ctx), path) }),
    "config:set": async ({ id, path, data }, ctx) => ({ success: await ctx.engine.setConfig(ownPanel(id, ctx), data, path) }),
}, "Panel operation failed");
