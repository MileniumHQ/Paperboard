import * as os from "os";
import { computerHostname } from "../server/hostname";
import { getDetailedOsInfo } from "../system/osInfo";
import { getNetworkIp } from "../core/util";
import { PAPERCRANE_VERSION } from "../system/discovery";
import { logger } from "../core/logger";
import type { RpcContext } from "./context";
import type { PaperCraneEngine } from "../engine/index";
import { forbidden, Refusal } from "./errors";
import { rpcModule } from "./dispatch";
import { getGpuReport } from "../system/gpu";
import { usageSampler, type UsageRoots } from "../system/usage";
import { requireReleaseOrder } from "../packages/releasePolicy";
import { installCraneRelease, confirmCraneUpdate } from "../packages/craneUpdate";
import { restartsOnFailure } from "../system/serviceManager";
import { daemonReleaseKey } from "@mileniumhq/release";
import { WORKLOAD_STOP_GRACE_MS } from "../engine/workloads";
import { t } from "../lang";

// self-update URL must be https or loopback http
function isSafeUpdateUrl(rawUrl: string): boolean {
    try {
        const url = new URL(rawUrl);
        if (url.protocol === "https:") return true;
        if (url.protocol === "http:") {
            return (
                url.hostname === "localhost" ||
                url.hostname === "127.0.0.1" ||
                url.hostname === "[::1]"
            );
        }
        return false;
    } catch (err) {
        // malformed URL fails closed (deny) — logged so update refusals
        // stay diagnosable instead of mysterious
        logger.warn("[system:update] refusing unparseable download URL:", err);
        return false;
    }
}

/** each panel's processes and Paperboard's own, for the usage report */
export function usageRoots(engine: PaperCraneEngine): UsageRoots {
    const panels = new Map<string, number[]>();
    const add = (owner: string, pid: number) => {
        const list = panels.get(owner);
        if (list) list.push(pid);
        else panels.set(owner, [pid]);
    };
    for (const { panelId, pid } of engine.serviceRoots()) add(panelId, pid);
    const paperboard = [process.pid];
    for (const { owner, pid } of engine.workloadRoots()) {
        if (owner) add(owner, pid);
        else paperboard.push(pid);
    }
    return { paperboard, panels };
}

// pairing a new computer, for `papercrane pair` on a daemon that has no
// interactive screen. A code makes a token that stands on its own, so only
// this computer makes one: a paired computer's would outlive its removal.
function pairing(ctx: RpcContext, action: string): RpcContext["auth"] {
    if (ctx.auth.noAuth) throw forbidden("Pairing is off: this daemon runs with --no-auth");
    if (!ctx.isOwnHost()) throw forbidden(`${action} needs this computer's own host credential (local/crane.json)`);
    return ctx.auth;
}

export const systemRpc = rpcModule({
    "system:ip": () => ({ ip: getNetworkIp() }),
    "system:info": async (_, ctx) => {
        const osInfo = await getDetailedOsInfo();
        if (ctx.callerPanelId() === null) await confirmCraneUpdate(process.execPath, PAPERCRANE_VERSION);
        return {
            service: "papercrane",
            version: PAPERCRANE_VERSION,
            hostname: computerHostname(),
            icon: ctx.peers?.ownIcon() ?? osInfo.icon,
            os: osInfo.os,
            osVersion: osInfo.osVersion,
            distroId: osInfo.distroId,
            distroName: osInfo.distroName,
            flavor: osInfo.flavor,
            machine: osInfo.machine,
            board: osInfo.board,
            operator: osInfo.operator,
            arch: process.arch,
            ip: getNetworkIp(),
            username: process.env.USER || os.userInfo().username,
        };
    },
    "system:gpus": () => getGpuReport(),
    "system:usage": (_, ctx) => usageSampler.sample(() => usageRoots(ctx.engine)),
    "system:pairing-start": (_, ctx, action) => ({ code: pairing(ctx, action).startPairing() }),
    "system:pairing-cancel": (_, ctx, action) => {
        const auth = pairing(ctx, action);
        const wasActive = auth.isPairingActive();
        if (wasActive) auth.cancelPairing();
        return { cancelled: wasActive };
    },
    "system:pairing-status": (_, ctx, action) => {
        const auth = pairing(ctx, action);
        return {
            active: auth.isPairingActive(),
            computers: auth.getAuthorizedClients()
                .filter((c) => c.clientName !== "host" && !c.panelId)
                .map((c) => ({ name: c.clientName, pairedAt: c.pairedAt })),
        };
    },
    "system:language": async ({ language }, ctx) => {
        await ctx.engine.useLanguage(language);
        return { success: true };
    },
    "system:close-all": async (_, ctx, action) => {
        if (!ctx.auth.noAuth && !ctx.isOwnHost()) {
            throw forbidden(`${action} needs this computer's own host credential (local/crane.json)`);
        }
        await ctx.engine.adopted();
        const [services, workloads] = await Promise.all([
            ctx.engine.stopAllServices(),
            ctx.engine.disposeClients(WORKLOAD_STOP_GRACE_MS),
        ]);
        if (services.failed.length) {
            throw new Error(`These panel services did not stop: ${services.failed.join(", ")}`);
        }
        return { services: services.stopped, workloads };
    },
    "system:update": async ({ downloadUrl, sha256, version, signature }, ctx) => {
        // replacing the daemon binary is host equipment, never panel
        // equipment: a scoped pcp_ token carries one panel claim and no
        // wider reach. Caller identity is the token claim, not a param.
        if (ctx.callerPanelId()) {
            logger.warn(`[system] scoped token claim "${ctx.callerPanelId()}" refused system:update`);
            throw forbidden("system:update is host-only; scoped panel tokens may not self-update the daemon");
        }
        // The URL and sha256 come from the caller; the authority for which
        // bytes are a Paperboard Server release is the offline release key.
        // A signature over (version, sha256) is required, and the version
        // must be newer than this daemon: an old signed binary cannot be
        // replayed as a downgrade.
        if (!downloadUrl || !isSafeUpdateUrl(downloadUrl)) {
            throw new Refusal("Refusing update: download URL must be https (or http to localhost)");
        }
        // checksum refusal happens BEFORE any network is touched and
        // before the client is told the update started
        if (!sha256 || !/^[a-f0-9]{64}$/i.test(sha256)) throw new Refusal("Refusing update: sha256 checksum is required");
        // platform capability is refused before release facts are checked:
        // a daemon that cannot swap its own binary refuses whatever the
        // caller signs. No in-place swap over a running executable on Windows.
        if (process.platform === "win32") throw new Refusal("Self-update is not supported on Windows yet");
        if (process.versions.electron) {
            // embedded daemon: "the crane binary" IS the running Electron
            // executable, which electron-updater owns. Swapping it here
            // would replace the app beneath its own updater, so the rename
            // must never happen.
            throw new Refusal("Self-update is not supported when the daemon runs embedded in Electron");
        }
        if (!version || /[\n\r]/.test(version)) throw new Refusal("Refusing update: the release version is required");
        // another app updated this computer first
        if (version === PAPERCRANE_VERSION) return { status: "current" };
        try {
            requireReleaseOrder({ version }, [{ version: PAPERCRANE_VERSION }], { requireNewer: true });
        } catch {
            throw new Refusal(`Refusing update: ${version} is not newer than the running ${PAPERCRANE_VERSION}`);
        }
        // asked before anything changes: a manager that can't say refuses the
        // update. A server without a daemon's lifecycle never stops for one
        const exitForUpdate = ctx.exitForUpdate && await restartsOnFailure() ? ctx.exitForUpdate : null;
        await installCraneRelease({ downloadUrl, sha256, version, signature, execPath: process.execPath, releaseKey: daemonReleaseKey() });
        // This daemon never starts its replacement itself: one started before
        // this daemon lets go of its port races index.ts's stale-instance
        // takeover. A service manager starts it once this one is gone; the
        // new daemon's system:info confirms it and removes the parked binary.
        if (!exitForUpdate) return { status: "awaiting-restart" };
        logger.info(`[system] Paperboard Server ${version} is in place; stopping for the service manager to start it`);
        // after this answer is on its way: stopped as for SIGTERM, workloads
        // keep running for the new daemon
        setImmediate(exitForUpdate);
        return { status: "restarting" };
    },
}, () => t("rpc.systemFailed"));
