import * as fs from "fs";
import { currentLanguage, LANGUAGE_MESSAGE, type Language } from "@mileniumhq/paperapi/strings";
import * as path from "path";
import * as cp from "child_process";
import * as crypto from "crypto";
import { logger } from "../core/logger";
import { getPaperboardDir } from "../core/paths";
import { isRecord } from "../core/storage";
import { validatePanelManifest } from "./panelManifest";
import { needsNewerPaperboard } from "./panelNeeds";
import { DisabledPanels } from "./disabledPanels";
import { DEFAULT_LISTEN_PORT } from "../cli/cli";
import { isPanelId, requirePanelId } from "@mileniumhq/paperapi/panelIdentity";
import type { PaperCraneAuth } from "../security/auth";
import type { MonitorLifecycle, MonitorServiceRecord } from "@mileniumhq/paperapi/monitorProtocol";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { t } from "../lang";

type ServiceChange = Omit<MonitorServiceRecord, "type" | "at" | "panel">;

/** the hooks a backup or restore asks a panel's service, by message name */
export type BackupHook = "before-backup" | "after-backup" | "before-restore" | "after-restore";
const BACKUP_HOOK_FLAGS = {
    "before-backup": "beforeBackup",
    "after-backup": "afterBackup",
    "before-restore": "beforeRestore",
    "after-restore": "afterRestore",
} as const satisfies Record<BackupHook, keyof RunningService>;

interface RunningService {
    process: cp.ChildProcess;
    state: "starting" | "ready" | "stopping" | "failed";
    ready: Promise<void>;
    rejectReady: (error: Error) => void;
    exited: Promise<void>;
    restartTimer?: ReturnType<typeof setTimeout>;
    readyTimer?: ReturnType<typeof setTimeout>;
    stopped: boolean;
    /** killed for not getting ready: no restart, but not a stop anyone asked for */
    timedOut?: boolean;
    crashCount: number;
    startedAt: number;
    /** the backup hooks the service said it has when it became ready */
    beforeBackup?: boolean;
    afterBackup?: boolean;
    beforeRestore?: boolean;
    afterRestore?: boolean;
    /** ... and that it stops its own processes for an update, and starts them after */
    beforeUpdate?: boolean;
    afterUpdate?: boolean;
    /** ... and that it hears how many of its panel's pages are open */
    pagesChanged?: boolean;
    /** the one hook it is answering now: a backup's, a restore's or an update's */
    asking?: { requestId: string; settle: (error: Error | null, result?: unknown) => void };
    /** the end of what it wrote to stderr: why it exited, when it says */
    stderrTail: string;
}

/** The connection a page says it is open on: it counts until it closes. */
export interface PageConnection {
    once(event: "close", listener: () => void): unknown;
}

const STDERR_TAIL_BYTES = 2000;

// What a service last wrote to stderr, as one line short enough for a
// lifecycle record: a service whose start fails exits 1 with the reason
// there. When it threw, the error lines are the reason ("error: ..." is
// Bun's plain Error); the source excerpt Bun prints around a throw (a
// minified bundle's lines, which carry raw newlines) and the stack are left
// out. Otherwise its last lines are, without stack frames.
function exitReason(stderrTail: string): string | undefined {
    const lines = stderrTail.split("\n").map((line) => line.trim());
    const thrown = lines.filter((line) => /^(error|(?:[A-Z]\w*)?Error)(\s*\[[^\]]*\])?: \S/.test(line)).map((line) => line.replace(/^error: /, ""));
    const kept = thrown.length ? [...new Set(thrown)] : lines.map((line) => line.replace(/(^|\s)\d+ \|.*$/, "").trim())
        .filter((line) => line && !/^at\s/.test(line) && !/^\^+$/.test(line));
    return kept.length ? kept.join(" · ").slice(-500) : undefined;
}

// How to spawn a panel service on this host. Node, Bun and Electron-as-node
// run the service module directly. A compiled PaperCrane binary embeds Bun's
// runtime, so it re-invokes its own executable in --panel-service mode and
// needs NO external Node/Bun: a remote machine running only the daemon binary
// can still run panel services. Exported pure for the decision test.
export function resolveServiceRuntime(
    execPath: string,
    versions: NodeJS.ProcessVersions,
    platform: NodeJS.Platform,
    pathEnv: string,
): { command: string; prefix: string[] } | null {
    const base = path.basename(execPath).toLowerCase();
    if (versions.electron || /^(node|bun)(\.exe)?$/.test(base)) return { command: execPath, prefix: [] };
    // embedded Bun runtime (compiled binary): run the service through our own entrypoint
    if ((versions as { bun?: string }).bun) return { command: execPath, prefix: ["--panel-service"] };
    for (const name of ["bun", "node"]) {
        for (const dir of pathEnv.split(path.delimiter)) {
            const candidate = path.join(dir, platform === "win32" ? `${name}.exe` : name);
            try { fs.accessSync(candidate, fs.constants.X_OK); return { command: candidate, prefix: [] }; }
            catch (err) { logger.debug(`[services] runtime candidate unavailable: ${candidate}`, err); }
        }
    }
    return null;
}

function runtime(): { command: string; prefix: string[] } {
    const resolved = resolveServiceRuntime(process.execPath, process.versions, process.platform, process.env.PATH || "");
    if (!resolved) throw new Error(t("panels.noRuntime"));
    return resolved;
}

/** Every generation owns its child, readiness receipt and timers. No
 * in-process fallback: a cached import cannot implement stop/restart. */
export class PanelServicesManager {
    private services = new Map<string, RunningService>();
    private auth: PaperCraneAuth | null = null;
    private port = DEFAULT_LISTEN_PORT;
    // the id every paired computer knows this one by, which each service is told
    private computerId: string | null = null;
    // who hears about services starting, getting ready, exiting and failing
    // (the traffic monitor); empty unless someone is watching
    private lifecycleListeners = new Set<(change: MonitorLifecycle) => void>();
    // why each panel's service last failed or exited unasked, until it is
    // ready again: the panel list carries it, so the shell can say why
    private failures = new Map<string, string>();
    /** panels whose service may not start while this daemon runs, and why */
    private readonly heldBack = new Map<string, string>();
    /** why no panel's service may start while this daemon runs, when none may */
    private allHeldBack: string | null = null;
    // each panel's open pages: the connection each says it is open on, until it closes
    private pages = new Map<string, Set<PageConnection>>();
    /** the panels this computer doesn't run */
    public readonly disabled: DisabledPanels;
    constructor(private baseDir = getPaperboardDir()) {
        this.disabled = new DisabledPanels(baseDir);
    }

    /** Hears every service state change from now on; returns the unsubscribe. */
    public onLifecycle(listener: (change: MonitorLifecycle) => void): () => void {
        this.lifecycleListeners.add(listener);
        return () => this.lifecycleListeners.delete(listener);
    }
    private announce(panel: string, change: ServiceChange): void {
        if (change.state === "ready") this.failures.delete(panel);
        else if (change.state === "failed" || change.state === "exited") {
            this.failures.set(panel, change.error ?? t("panels.serviceExited", { code: String(change.code ?? t("panels.unknownCode")) }));
        }
        for (const listener of this.lifecycleListeners) {
            try {
                listener({ type: "service", panel, ...change });
            } catch (err) { logger.error(`[services] lifecycle listener failed for ${panel}`, err); }
        }
    }

    public init(port: number, auth: PaperCraneAuth, computerId: string): void {
        this.port = port;
        this.setAuth(auth, computerId);
        this.startAll();
    }
    /** Why the panel's service last failed or exited unasked; undefined once it is ready again. */
    public failure(panelId: string): string | undefined {
        return this.failures.get(panelId);
    }
    /** What each service is started with: its panel's credential, from `auth`, and the id of the computer it runs on. */
    public setAuth(auth: PaperCraneAuth, computerId: string): void {
        this.auth = auth;
        this.computerId = computerId;
    }
    public tokenForPanel(panelId: string): string {
        if (!isPanelId(panelId) || !this.auth) return "";
        return this.auth.issuePanelToken(panelId);
    }
    public startAll(): void {
        const dir = path.join(this.baseDir, "panels");
        if (!fs.existsSync(dir)) return;
        for (const id of fs.readdirSync(dir)) {
            if (!isPanelId(id)) continue;
            try {
                const manifest = this.manifest(id);
                if (manifest?.autostart !== false) this.startService(id);
            } catch (err) {
                logger.error(`[services] ${id} could not start`, err);
                this.announce(id, { state: "failed", error: errorMessage(err) });
            }
        }
    }
    private manifest(id: string) {
        const file = path.join(this.baseDir, "panels", id, "manifest.json");
        if (!fs.existsSync(file)) return null;
        return validatePanelManifest(JSON.parse(fs.readFileSync(file, "utf8")), id);
    }
    /** Keeps the panel's service from starting while this daemon runs, for `why`: its files can't be trusted. */
    public holdBack(panelId: string, why: string): void {
        this.heldBack.set(requirePanelId(panelId), why);
    }
    /** Keeps every panel's service from starting while this daemon runs, for `why`: which panel's files can't be trusted is not known. */
    public holdBackAll(why: string): void {
        this.allHeldBack = why;
    }
    public startService(panelId: string, crashCount = 0): boolean {
        const id = requirePanelId(panelId);
        const held = this.allHeldBack ?? this.heldBack.get(id);
        if (held) throw new Error(held);
        const existing = this.services.get(id);
        if (existing && !existing.stopped && existing.state !== "failed") return true;
        if (existing && !existing.stopped && existing.process.exitCode === null && existing.process.signalCode === null) {
            throw new Error(t("panels.stillStopping", { panel: id }));
        }
        if (this.disabled.has(id)) return false;
        const manifest = this.manifest(id);
        if (!manifest?.service) return false;
        // a panel newer than this Paperboard would fail on what it doesn't have yet
        const tooNew = manifest && needsNewerPaperboard(manifest);
        if (tooNew) throw new Error(tooNew);
        const cwd = path.join(this.baseDir, "panels", id);
        const script = path.resolve(cwd, String(manifest.service));
        if (!fs.statSync(script).isFile()) throw new Error(`Service entry is not a file: ${id}`);
        const token = this.tokenForPanel(id);
        if (!token) throw new Error(`Cannot start ${id}: no scoped credential issuer`);
        if (!this.computerId) throw new Error(`Cannot start ${id}: this computer's id isn't known yet`);
        const { command, prefix } = runtime();
        const env: NodeJS.ProcessEnv = { ...process.env, PAPERBOARD_PANEL_ID: id, PAPERCRANE_PANEL_TOKEN: token,
            PAPERCRANE_PORT: String(this.port), PAPERBOARD_COMPUTER_ID: this.computerId, PAPERBOARD_DIR: this.baseDir, PAPERBOARD_LANGUAGE: currentLanguage() };
        delete env.PAPERCRANE_TOKEN;
        if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
        const child = cp.spawn(command, [...prefix, script], { cwd, env, stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true });
        let resolveReady!: () => void;
        let rejectReady!: (error: Error) => void;
        let resolveExit!: () => void;
        const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
        // startAll is intentionally asynchronous; failed readiness stays visible
        // and waitUntilReady still rejects for an installing caller.
        void ready.catch((err) => logger.error(`[services] ${id} readiness failed`, err));
        const entry: RunningService = { process: child, state: "starting", ready, rejectReady,
            exited: new Promise<void>((resolve) => { resolveExit = resolve; }), stopped: false, crashCount, startedAt: Date.now(), stderrTail: "" };
        this.services.set(id, entry);
        this.announce(id, { state: "starting", ...(child.pid !== undefined ? { pid: child.pid } : {}) });
        entry.readyTimer = setTimeout(() => {
            entry.state = "failed";
            entry.stopped = true;
            entry.timedOut = true;
            this.announce(id, { state: "failed", error: `did not report ready within 20s` });
            rejectReady(new Error(`Service ${id} did not report ready within 20s`));
            child.kill("SIGKILL");
        }, 20_000);
        entry.readyTimer.unref?.();
        child.on("message", (message) => {
            if (!isRecord(message)) return;
            if (typeof message.type === "string" && message.type.startsWith("paperboard:") && message.type.endsWith("-done")) {
                const pending = entry.asking;
                if (pending && message.requestId === pending.requestId) {
                    pending.settle(message.error ? new Error(String(message.error).slice(0, 500)) : null, message.result);
                }
                return;
            }
            if (message?.type !== "paperboard:service-ready" || message.panelId !== id || entry.stopped) return;
            clearTimeout(entry.readyTimer);
            entry.beforeBackup = message.beforeBackup === true;
            entry.beforeRestore = message.beforeRestore === true;
            entry.afterBackup = message.afterBackup === true;
            entry.afterRestore = message.afterRestore === true;
            entry.beforeUpdate = message.beforeUpdate === true;
            entry.afterUpdate = message.afterUpdate === true;
            entry.pagesChanged = message.pagesChanged === true;
            entry.state = "ready";
            this.announce(id, { state: "ready", ...(child.pid !== undefined ? { pid: child.pid } : {}) });
            resolveReady();
            // what it hears first is how many pages are open now
            this.tellPages(id);
        });
        child.stdout?.on("data", (chunk: Buffer) => logger.info(`[service:${id}] ${chunk.toString("utf8").slice(0, 65536)}`));
        child.stderr?.on("data", (chunk: Buffer) => {
            const text = chunk.toString("utf8");
            entry.stderrTail = (entry.stderrTail + text).slice(-STDERR_TAIL_BYTES);
            logger.warn(`[service:${id}] ${text.slice(0, 65536)}`);
        });
        child.on("error", (err) => {
            entry.state = "failed";
            this.announce(id, { state: "failed", error: err.message });
            rejectReady(err);
            logger.error(`[services] ${id} process error`, err);
        });
        child.once("close", (code) => {
            clearTimeout(entry.readyTimer);
            // an exit nobody asked for carries the service's own last words,
            // so the monitor and an installing caller say why, not only the
            // code; one killed for not getting ready was not asked to stop
            const asked = entry.stopped && !entry.timedOut;
            const reason = asked ? undefined : exitReason(entry.stderrTail) ?? (entry.timedOut ? "did not report ready within 20s" : undefined);
            this.announce(id, asked ? { state: "stopped", code } : { state: "exited", code, ...(reason ? { error: reason } : {}) });
            entry.asking?.settle(new Error(`Service ${id} exited before it answered`));
            resolveExit();
            rejectReady(new Error(`Service ${id} exited before it was ready (code ${code})${reason ? `: ${reason}` : ""}`));
            if (entry.stopped || this.services.get(id) !== entry) return;
            entry.state = "failed";
            const crashes = Date.now() - entry.startedAt < 30_000 ? entry.crashCount + 1 : 1;
            logger.warn(`[services] ${id} exited (${code}); consecutive crashes: ${crashes}`);
            if (crashes > 5) return;
            entry.restartTimer = setTimeout(() => {
                if (entry.stopped || this.services.get(id) !== entry) return;
                this.services.delete(id);
                try { this.startService(id, crashes); }
                catch (err) {
                    logger.error(`[services] ${id} restart failed`, err);
                    this.announce(id, { state: "failed", error: errorMessage(err) });
                }
            }, Math.min(10_000, 1000 * 2 ** (crashes - 1)));
            entry.restartTimer.unref?.();
        });
        return true;
    }
    /** the backup hooks the panel's ready service has; null when it is not running or ready */
    public backupHooks(id: string): ReadonlySet<BackupHook> | null {
        const entry = this.services.get(requirePanelId(id));
        if (!entry || entry.stopped || entry.state !== "ready") return null;
        return new Set((Object.keys(BACKUP_HOOK_FLAGS) as BackupHook[]).filter((hook) => entry[BACKUP_HOOK_FLAGS[hook]]));
    }

    /**
     * Asks the panel's ready service one of its backup hooks and resolves
     * with its answer. Rejects when the service is not running or ready,
     * does not have the hook, failed, or did not answer in time.
     */
    public async askBackupHook(id: string, hook: BackupHook, payload: Record<string, unknown>, timeoutMs = 300_000): Promise<unknown> {
        const entry = this.services.get(requirePanelId(id));
        if (!entry || entry.stopped || entry.state !== "ready") throw new Error(t("panels.serviceStopped"));
        if (!entry[BACKUP_HOOK_FLAGS[hook]]) throw new Error(`The panel's service has no ${BACKUP_HOOK_FLAGS[hook]}`);
        return this.ask(id, entry, hook, payload, timeoutMs);
    }
    /**
     * Asks a ready service that handles it (its definition has
     * beforeUpdate) to stop the listed processes its own way before an
     * update. Resolves false when the service does not take part, rejects
     * when it refused or did not answer in time.
     */
    public async prepareForUpdate(id: string, processes: string[], timeoutMs = 300_000): Promise<boolean> {
        const entry = this.services.get(requirePanelId(id));
        if (!entry || entry.stopped || entry.state !== "ready" || !entry.beforeUpdate) return false;
        await this.ask(id, entry, "before-update", { processes }, timeoutMs);
        return true;
    }
    /** Tells a ready service that hears it (afterUpdate) how an update that stopped its processes ended. */
    public tellUpdateEnded(id: string, ended: { processes: string[]; ok: boolean; error?: string }): boolean {
        const entry = this.services.get(requirePanelId(id));
        if (!entry || entry.stopped || entry.state !== "ready" || !entry.afterUpdate) return false;
        entry.process.send({ type: "paperboard:after-update", ended }, (err) => {
            if (err) logger.error(`[services] ${id} was not told its update ended`, err);
        });
        return true;
    }
    private async ask(id: string, entry: RunningService, hook: BackupHook | "before-update", payload: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
        if (entry.asking) throw new Error(`Service ${id} is already answering for something else`);
        const requestId = crypto.randomUUID();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await new Promise<unknown>((resolve, reject) => {
                let settled = false;
                const settle = (error: Error | null, result?: unknown) => {
                    if (settled) return;
                    settled = true;
                    if (error) reject(error);
                    else resolve(result ?? null);
                };
                entry.asking = { requestId, settle };
                timer = setTimeout(() => settle(new Error(`Service ${id} did not answer ${hook} within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
                timer.unref?.();
                entry.process.send({ type: `paperboard:${hook}`, requestId, ...payload }, (err) => { if (err) settle(err); });
            });
        } finally {
            clearTimeout(timer);
            // set inside the promise above, which narrowing does not see
            const current = entry.asking as RunningService["asking"];
            if (current?.requestId === requestId) entry.asking = undefined;
        }
    }
    /**
     * One of the panel's pages is open, on `connection` (its page's own),
     * until that closes: a ready service that hears it (onPagesChanged) is
     * told how many are open each time the count changes.
     */
    public pageOpened(id: string, connection: PageConnection): void {
        const panelId = requirePanelId(id);
        let open = this.pages.get(panelId);
        if (!open) this.pages.set(panelId, (open = new Set()));
        if (open.has(connection)) return;
        open.add(connection);
        connection.once("close", () => {
            const still = this.pages.get(panelId);
            if (!still?.delete(connection)) return;
            if (still.size === 0) this.pages.delete(panelId);
            this.tellPages(panelId);
        });
        this.tellPages(panelId);
    }
    /** How many of the panel's pages are open. */
    public pagesOpen(id: string): number {
        return this.pages.get(requirePanelId(id))?.size ?? 0;
    }
    /** Tells every running service the language Paperboard shows now. */
    public tellLanguage(language: Language): void {
        for (const [id, entry] of this.services) {
            if (entry.stopped || !entry.process.connected) continue;
            entry.process.send({ type: LANGUAGE_MESSAGE, language }, (err) => {
                if (err) logger.error(`[services] ${id} was not told the language changed`, err);
            });
        }
    }
    private tellPages(id: string): void {
        const entry = this.services.get(id);
        if (!entry || entry.stopped || entry.state !== "ready" || !entry.pagesChanged) return;
        entry.process.send({ type: "paperboard:pages", open: this.pagesOpen(id) }, (err) => {
            if (err) logger.error(`[services] ${id} was not told how many of its pages are open`, err);
        });
    }
    /** Starts the panel's service and waits until it is ready; false when the panel declares none. */
    public async startAndWait(id: string): Promise<boolean> {
        if (!this.startService(id)) return false;
        await this.waitUntilReady(id);
        return true;
    }
    public async waitUntilReady(id: string): Promise<void> {
        const entry = this.services.get(id);
        if (entry) await entry.ready;
    }
    /** true while the service is meant to run (started and not stopped),
     * including while it waits to restart after a crash */
    public isActive(id: string): boolean {
        const entry = this.services.get(requirePanelId(id));
        return !!entry && !entry.stopped;
    }
    /** Live service children, including those whose stop has not finished. */
    public runningCount(): number {
        let count = 0;
        for (const entry of this.services.values()) {
            if (entry.process.pid !== undefined && entry.process.exitCode === null && entry.process.signalCode === null) count++;
        }
        return count;
    }
    /** Each running service's process, by panel. */
    public processRoots(): Array<{ panelId: string; pid: number }> {
        const roots: Array<{ panelId: string; pid: number }> = [];
        for (const [panelId, entry] of this.services) {
            const pid = entry.process.pid;
            if (pid !== undefined && entry.process.exitCode === null && entry.process.signalCode === null) roots.push({ panelId, pid });
        }
        return roots;
    }
    public async stopService(id: string, graceMs = 3000): Promise<void> {
        const entry = this.services.get(requirePanelId(id));
        if (!entry) return;
        entry.stopped = true;
        entry.timedOut = false;
        entry.state = "stopping";
        clearTimeout(entry.restartTimer);
        clearTimeout(entry.readyTimer);
        entry.rejectReady(new Error(`Service ${id} was stopped`));
        if (entry.process.exitCode === null && entry.process.signalCode === null) {
            entry.process.kill("SIGTERM");
            const escalation = setTimeout(() => entry.process.kill("SIGKILL"), graceMs);
            let deadline: ReturnType<typeof setTimeout> | undefined;
            try {
                await Promise.race([entry.exited, new Promise<never>((_, reject) => {
                    deadline = setTimeout(() => reject(new Error(`Service ${id} did not exit; refusing to remove its files`)), graceMs + 3000);
                })]);
            } finally { clearTimeout(escalation); clearTimeout(deadline); }
        }
        if (this.services.get(id) === entry) this.services.delete(id);
    }
    /** An uninstalled panel: its credentials stop working and its last failure is forgotten. */
    public revokePanel(id: string): void {
        this.auth?.revokePanelTokens(requirePanelId(id));
        this.failures.delete(id);
    }
    /** Stops every service with its SIGTERM grace; one that will not stop is named, logged and left to stopAll. */
    public async stopAllServices(graceMs = 3000): Promise<{ stopped: number; failed: string[] }> {
        const failed: string[] = [];
        // a service waiting to restart after a crash is stopped too, but
        // only one that was running counts as stopped
        const running = new Set(this.processRoots().map((root) => root.panelId));
        await Promise.all([...this.services.keys()].map((id) =>
            this.stopService(id, graceMs).catch((err) => {
                failed.push(id);
                logger.error(`[services] ${id} did not stop:`, err);
            }),
        ));
        return { stopped: [...running].filter((id) => !failed.includes(id)).length, failed };
    }
    /** Synchronous last-resort exit hook: a SIGKILL, with no grace. */
    public stopAll(): void {
        for (const entry of this.services.values()) {
            entry.stopped = true;
            clearTimeout(entry.restartTimer); clearTimeout(entry.readyTimer);
            entry.rejectReady(new Error("Daemon is stopping"));
            try { entry.process.kill("SIGKILL"); } catch (err) { logger.error("[services] final kill failed", err); }
        }
        this.services.clear();
    }
}
export const panelServices = new PanelServicesManager();
