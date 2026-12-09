import type { RpcContext } from "./context";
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
        // ifUnused (the updater): held while it runs something people rely on (engine.updatePanel)
        if (ifUnused) {
            await ctx.keeper?.settled(panelId);
            return ctx.engine.updatePanel(panelId, expected, progress);
        }
        const install = () => ctx.engine.installPanel(panelId, expected, progress);
        if (ctx.keeper) return { panel: await ctx.keeper.installHere(panelId, expected.allowDowngrade, install) };
        const panel = await install();
        ctx.peers?.addPanel(panelId, panel.version);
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
