import type { RpcContext } from "./context";
import { Refusal, rpcErrorCode } from "./errors";
import { ErrorCode } from "../core/protocol";
import { rpcModule } from "./dispatch";
import { resourcePanelId } from "../security/principal";
import { installPanelHere, uninstallPanelHere } from "../panels/panelOps";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import type { DownloadProgressPayload } from "../packages/download";
import { t } from "../lang";

function ownPanel(requested: string, ctx: RpcContext): string {
    return resourcePanelId(ctx.callerPanelId(), requested)!;
}

// a failure of the operation itself is answered as what failed, with the code
// of the failure under it when it has one (NOT_FOUND for a panel not installed)
async function failedAs<T>(failed: (reason: string) => string, run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (err) {
        // the words are translated; a caller tells failures apart by the code
        const code = rpcErrorCode(err);
        throw new Refusal(failed(errorMessage(err)), code === ErrorCode.INTERNAL ? undefined : code);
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
        return { panel: await installPanelHere(ctx, panelId, expected, progress) };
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
        return failedAs((reason) => t("rpc.uninstallFailed", { reason }), async () => ({ success: true, ...(await uninstallPanelHere(ctx, owned, deleteData === true)) }));
    },
    "panel:setEnabled": ({ panelId, enabled, stop }, ctx) =>
        failedAs((reason) => (enabled ? t("rpc.enableFailed", { reason }) : t("rpc.disableFailed", { reason })), () => ctx.engine.setPanelEnabled(panelId, enabled, stop === true)),
    "panel:restartService": ({ panelId }, ctx) => {
        const owned = ownPanel(panelId, ctx);
        return failedAs((reason) => t("rpc.restartFailed", { reason }), async () => ({ restarted: await ctx.engine.restartPanelService(owned) }));
    },
    "config:get": async ({ id, path }, ctx) => ({ data: await ctx.engine.getConfig(ownPanel(id, ctx), path) }),
    "config:set": async ({ id, path, data }, ctx) => ({ success: await ctx.engine.setConfig(ownPanel(id, ctx), data, path) }),
}, () => t("rpc.panelFailed"));
