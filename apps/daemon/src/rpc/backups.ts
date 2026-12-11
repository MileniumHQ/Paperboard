import type { PaperCraneEngine } from "../engine/index";
import type { RpcContext } from "./context";
import { rpcModule } from "./dispatch";
import { forbidden } from "./errors";
import { resourcePanelId } from "../security/principal";
import { BackupService } from "../backups/service";
import { t } from "../lang";

// one service per engine; it lives as long as the engine does
const services = new WeakMap<PaperCraneEngine, BackupService>();

export function backupServiceFor(engine: PaperCraneEngine): BackupService {
    let service = services.get(engine);
    if (!service) {
        service = new BackupService(engine);
        services.set(engine, service);
    }
    return service;
}

const backups = (ctx: RpcContext) => backupServiceFor(ctx.engine);
// a panel's credential names its own backups unless it says whose
const panelOf = (panelId: string, ctx: RpcContext) => resourcePanelId(ctx.callerPanelId(), panelId)!;

const which = (params: { panelId: string; target?: string; backupId: string; locationId?: string }, ctx: RpcContext) => ({
    panelId: panelOf(params.panelId, ctx),
    target: params.target ?? null,
    backupId: params.backupId,
    locationId: params.locationId ?? null,
});

// Locations are the user's choice, made in the shell: every location
// action needs host authority (PaperAPI's protocol/rpc.ts).
export const backupsRpc = rpcModule({
    "backup:locations": (_, ctx) => ({ locations: backups(ctx).locations.list() }),
    "backup:locations-problem": (_, ctx) => ({ problem: backups(ctx).locations.problem() }),
    "backup:locations-recover": (_, ctx) => backups(ctx).locations.recover(),
    "backup:location-usage": ({ locationId }, ctx) => backups(ctx).locations.usage(locationId),
    "backup:location-add": ({ location }, ctx) => backups(ctx).locations.add(location),
    "backup:location-reconnect": (params, ctx) => backups(ctx).locations.reconnect(params.locationId, params),
    "backup:location-remove": async ({ locationId }, ctx) => {
        await backups(ctx).locations.remove(locationId);
        return { success: true };
    },
    "backup:locations-found": async (_, ctx) => ({ drives: await backups(ctx).locations.found() }),
    "backup:location-use-here": ({ locationId }, ctx) => backups(ctx).locations.useHere(locationId),
    "backup:location-secrets": ({ locationId }, ctx, action) => {
        // for another computer's daemon, which keeps them in its own vault: never for an app or a panel
        const token = ctx.callerToken();
        if (!token || ctx.isOwnHost() || !ctx.peers) throw forbidden(`${action} is for a computer that paired here`);
        ctx.peers.requireListed(token);
        return backups(ctx).locations.secretsFor(locationId);
    },
    "backup:stored": ({ prefix }, ctx) => backups(ctx).stored(prefix),
    "backup:stored-folder": ({ name }, ctx) => {
        backups(ctx).storedFolder(name);
        return { success: true };
    },
    "backup:stored-remove": async ({ name }, ctx) => {
        await backups(ctx).storedRemove(name);
        return { success: true };
    },
    "backup:panel-location-set": async ({ panelId, target, locationId }, ctx) => {
        const panel = panelOf(panelId, ctx);
        await backups(ctx).locations.setForPanel(panel, target ?? null, locationId);
        return backups(ctx).status(panel, target ?? null);
    },
    "backup:status": ({ panelId, target }, ctx) => backups(ctx).status(panelOf(panelId, ctx), target ?? null),
    "backup:progress": ({ panelId }, ctx) => ({ progress: backups(ctx).progressFor(panelOf(panelId, ctx)) }),
    "backup:create": ({ panelId, target, label }, ctx) => backups(ctx).create(panelOf(panelId, ctx), target ?? null, label ?? null, ctx.signal),
    "backup:list": async ({ panelId, target }, ctx) => ({ backups: await backups(ctx).list(panelOf(panelId, ctx), target ?? null) }),
    "backup:everywhere": async ({ panelId }, ctx) => ({ locations: await backups(ctx).everywhere(panelId ?? null) }),
    "backup:contents": (params, ctx) => backups(ctx).contents(which(params, ctx), params.folder),
    "backup:copy": (params, ctx) =>
        backups(ctx).copyOut(which(params, ctx), { into: params.into, paths: params.paths ?? null, as: params.as, exists: params.exists, name: params.name ?? null }),
    // never stopped halfway: a cancel isn't heard, and it finishes or puts everything back
    "backup:restore": ({ panelId, target, backupId, from }, ctx) =>
        backups(ctx).restore(panelOf(panelId, ctx), target ?? null, backupId, from ? { target: from.target ?? null, locationId: from.locationId } : null),
    "backup:delete": async (params, ctx) => {
        await backups(ctx).remove(which(params, ctx));
        return { success: true };
    },
}, () => t("rpc.backupFailed"));
