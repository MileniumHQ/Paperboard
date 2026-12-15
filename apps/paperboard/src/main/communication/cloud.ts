// Main owns one sign-in attempt and the account bearer. Only the daemon
// verifies link answers and changes mesh trust.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
    bool, computerListing, credentialId, cutText, decode, deviceStartAnswer, endorsement, id, int, linkAnswer, list, nullable, object, oneOf,
    optional, origin, readJsonResponse, text, type Codec, type DeviceStartAnswer, type LinkAnswer, type Untrusted,
} from "@mileniumhq/paperapi/cloud/trust";
import { ensurePrivateDir, getLocalDir } from "daemon/core/paths";
import { isRecord, readStateFileSync, unrefTimer, writeJsonAtomicSync } from "daemon/core/storage";
import { billingUrl, getCloudConfig, type CloudConfig } from "../../shared/cloudConfig";
import { cloudErrorMessage, errorCode } from "../../shared/cloudErrors";
import { t } from "../../shared/lang";
import type {
    CloudActionAnswer, ShellAccountState, LocalCloudState,
    CloudActionRequest,
    CloudSignInPollResult,
    CloudSignInStartResult,
} from "../../shared/shellContract";
import { accountState, changedState, checkCloudAnswer, okAnswer, portalAnswer } from "../../shared/cloudAnswer";
import connectionPool from "./papercrane/ConnectionPool";
import { pushToShells } from "./shellPush";

const CLOUD_SESSION_FILE = "cloud_session.json";
const POLL_INTERVAL_MS = 2_000;
const CLOUD_TIMEOUT_MS = 20_000;
const LOCAL_TIMEOUT_MS = 15_000;

interface StoredCloudSession {
    version: 1;
    origin: string;
    sessionToken: string;
    sessionId: string;
    expiresAt: number;
}

interface Attempt {
    generation: number;
    attemptId: string;
    expiresAt: number;
    controller: AbortController;
    expiry?: ReturnType<typeof setTimeout>;
    poll?: ReturnType<typeof setTimeout>;
}

const startAnswer = object({ fragment: text(128), secretHash: id, meshId: id, userCode: text(9, 9), expiresAt: int(0) });
const finishAnswer = object({ meshId: id, epoch: int(0), listing: computerListing, endorsement });
const pollAnswer = object({
    status: oneOf("approved", "denied", "pending", "expired"), sessionToken: optional(id), sessionId: optional(text(128)),
    expiresAt: optional(int(0)), linkAnswer: optional(linkAnswer),
});
// what a computer's daemon answers when it turns a /cloud/* request down
const daemonRefusal = object({ error: text(64), message: text(4096) });

/** a computer's refusal; its trust files not reading stands until they're fixed, so it says why */
function localRefusal(status: number, data: Untrusted): Error {
    try {
        const refusal = decode(daemonRefusal, data);
        if (refusal.error === "trust_unreadable") return new Error(t("account.errors.trustUnreadable", { reason: refusal.message }));
    } catch {
        // quiet: any other answer is said by its status below
    }
    return new Error(t("account.errors.computerStatus", { status }));
}

const localStatus = object({
    linked: bool, connected: bool, computerId: id, identityPublicKey: id, meshId: id, meshPublicKey: id, epoch: int(0), linkId: id,
    link: nullable(object({ cloudOrigin: origin, appOrigin: origin, accountId: text(64) })),
    controllers: list(object({ credentialId }), 32), needsEndorsement: bool, rotationProblem: nullable(text(4096)),
    grants: list(object({ grantId: id, clientName: text(80), computerId: id, scopes: list(text(64), 32), expiresAt: int(0), credentialId, revoked: bool }), 1024),
});

/** The computer this app runs beside, as linking reaches it. */
export interface LocalDaemon {
    port: number;
    token: string;
    /** the name the app shows for it */
    name?: string;
}

function isStoredCloudSession(v: unknown): v is StoredCloudSession {
    return (
        isRecord(v) &&
        v.version === 1 &&
        typeof v.origin === "string" &&
        v.origin.length > 0 &&
        typeof v.sessionToken === "string" &&
        v.sessionToken.length > 0 &&
        typeof v.sessionId === "string" &&
        v.sessionId.length > 0 &&
        typeof v.expiresAt === "number"
    );
}

export interface DesktopCloudDeps {
    /** Directory for persisting cloud_session.json (typically app.getPath("userData")). */
    sessionDir: () => string;
    /** Opens a URL in the user's default system browser (shell.openExternal). */
    openExternal: (url: string) => Promise<void>;
    /** Optional fetch override for tests. */
    fetchImpl?: typeof fetch;
    /** Optional origin override for tests. */
    originOverride?: string | null;
    /** Optional app origin override for tests (defaults to the build's). */
    appOriginOverride?: string | null;
    /** Optional callback when account state changes (defaults to pushToShell). */
    onStateChanged?: (state: ShellAccountState | null) => void;
    /** How often main polls a sign-in (default 2s). */
    pollIntervalMs?: number;
    /** How long a Cloud request may take, body included (default 20s). */
    requestTimeoutMs?: number;
    /** Reaches the local daemon (defaults to the connection pool's local computer). */
    localDaemon?: () => Promise<LocalDaemon>;
}

async function poolDaemon(): Promise<LocalDaemon> {
    const local = connectionPool.getClient("local");
    if (!local.getLocalCredentials()) {
        await local.connect();
    }
    const creds = local.getLocalCredentials();
    if (!creds) {
        throw new Error(t("account.errors.computerNotReady"));
    }
    return { ...creds, name: connectionPool.listComputers().find((c) => c.id === "local")?.name };
}

export class DesktopCloudManager {
    private generation = 0;
    private sessionGeneration = 0;
    private attempt?: Attempt;
    private result?: { attemptId: string; value: CloudSignInPollResult };
    private readonly fetchImpl: typeof fetch;
    private readonly onStateChanged: (state: ShellAccountState | null) => void;

    constructor(private readonly deps: DesktopCloudDeps) {
        this.fetchImpl = deps.fetchImpl ?? fetch;
        this.onStateChanged = deps.onStateChanged ?? ((state) => pushToShells("cloud-state-changed", state));
    }

    getConfig(): CloudConfig {
        return getCloudConfig(this.deps.originOverride, this.deps.appOriginOverride);
    }

    private async local<T>(daemon: LocalDaemon, route: string, codec: Codec<T>, body?: object, signal?: AbortSignal): Promise<T> {
        const timeout = AbortSignal.timeout(LOCAL_TIMEOUT_MS);
        const response = await this.fetchImpl(`http://127.0.0.1:${daemon.port}/cloud/${route}`, {
            method: body ? "POST" : "GET",
            body: body && JSON.stringify(body),
            headers: { Authorization: `Bearer ${daemon.token}`, "Content-Type": "application/json" },
            redirect: "manual", signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        });
        const data = await readJsonResponse(response, 256 * 1024);
        if (!response.ok) throw localRefusal(response.status, data);
        return decode(codec, data);
    }

    private requireOrigin(): string {
        const cfg = this.getConfig();
        if (!cfg.enabled || !cfg.origin) {
            throw new Error(t("account.signInUnavailable"));
        }
        return cfg.origin;
    }

    private sessionFilePath(): string {
        return path.join(this.deps.sessionDir(), CLOUD_SESSION_FILE);
    }

    private readSession(): StoredCloudSession | null {
        const origin = this.getConfig().origin;
        if (!origin) return null;
        const file = this.sessionFilePath();
        const stored = readStateFileSync<StoredCloudSession | null>(
            file,
            null,
            "cloud desktop session",
            (v) => v === null || isStoredCloudSession(v),
        );
        if (!stored) return null;
        if (stored.origin !== origin) return null;
        if (stored.expiresAt <= Date.now()) {
            this.clearSession();
            return null;
        }
        return stored;
    }

    private saveSession(session: StoredCloudSession): void {
        const file = this.sessionFilePath();
        ensurePrivateDir(path.dirname(file));
        writeJsonAtomicSync(file, session, { mode: 0o600 });
        this.sessionGeneration++;
        if (process.platform !== "win32") {
            try {
                fs.chmodSync(file, 0o600);
            } catch {
                // quiet: best-effort permission tightening
            }
        }
    }

    private clearSession(): void {
        this.sessionGeneration++;
        fs.rmSync(this.sessionFilePath(), { force: true });
    }

    private async request<T>(codec: Codec<T>, path: string, init: RequestInit = {}, auth: "account" | "public" | StoredCloudSession = "account"): Promise<T> {
        const headers = new Headers(init.headers);
        if (init.body) headers.set("Content-Type", "application/json");
        const session = auth === "account" ? this.readSession() : auth === "public" ? null : auth;
        if (auth === "account" && !session) throw new Error(t("account.errors.signedOut"));
        if (session) headers.set("Authorization", `Bearer ${session.sessionToken}`);
        const generation = this.sessionGeneration;
        const timeout = AbortSignal.timeout(this.deps.requestTimeoutMs ?? CLOUD_TIMEOUT_MS);
        const signal = init.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
        const response = await this.fetchImpl(this.requireOrigin() + path, { ...init, headers, signal, redirect: "manual" }).catch(() => {
            throw new Error(t("account.errors.offline"));
        });
        const data = await readJsonResponse(response, 1024 * 1024).catch(() => {
            throw new Error(signal.aborted ? t("account.errors.offline") : cloudErrorMessage(response.status, "unknown"));
        });
        if (auth === "account" && this.sessionGeneration !== generation) throw new Error(t("account.errors.signedOut"));
        if (!response.ok) {
            const code = errorCode(data);
            if (response.status === 401 && code === "unauthenticated" && auth === "account") {
                this.clearSession();
                this.onStateChanged(null);
            }
            throw new Error(cloudErrorMessage(response.status, code));
        }
        try {
            return decode(codec, data);
        } catch {
            // quiet: never include Cloud-supplied field names in an error
            throw new Error(cloudErrorMessage(response.status, "unknown"));
        }
    }

    private forShell({ meshes: _meshes, ...state }: ReturnType<typeof accountState>): ShellAccountState {
        checkCloudAnswer(state);
        return state;
    }

    async getState(): Promise<ShellAccountState | null> {
        if (!this.readSession()) return null;
        try {
            return this.forShell(await this.request(accountState, "/v1/account"));
        } catch (err) {
            if (!this.readSession()) return null;
            throw err;
        }
    }

    private invalidate(): void {
        this.generation++;
        const old = this.attempt;
        this.attempt = undefined;
        this.result = undefined;
        clearTimeout(old?.poll);
        clearTimeout(old?.expiry);
        old?.controller.abort();
    }

    private current(attempt: Attempt): boolean {
        if (attempt.generation !== this.generation) return false;
        if (Date.now() < attempt.expiresAt) return true;
        this.invalidate();
        return false;
    }

    private guard(attempt: Attempt): void {
        if (!this.current(attempt)) throw new Error(t("account.signInExpired"));
    }

    async startSignIn(attemptId: string): Promise<CloudSignInStartResult> {
        this.invalidate();
        const attempt: Attempt = { attemptId, generation: this.generation, controller: new AbortController(), expiresAt: Date.now() + 600_000 };
        this.attempt = attempt;
        const { signal } = attempt.controller;
        try {
            const daemon = await (this.deps.localDaemon ?? poolDaemon)();
            this.guard(attempt);
            const local = await this.local(daemon, "link/start", startAnswer, { cloudOrigin: this.requireOrigin(), appOrigin: this.getConfig().appOrigin }, signal);
            attempt.expiresAt = Math.min(attempt.expiresAt, local.expiresAt);
            this.guard(attempt);
            const started = await this.request(deviceStartAnswer, "/v1/auth/device/start", {
                method: "POST", signal,
                body: JSON.stringify({ deviceName: cutText(daemon.name || os.hostname(), 80), kind: "desktop", secretHash: local.secretHash, meshId: local.meshId }),
            }, "public");
            attempt.expiresAt = Math.min(attempt.expiresAt, started.expiresAt);
            this.guard(attempt);
            attempt.expiry = setTimeout(() => {
                if (attempt.generation === this.generation) this.invalidate();
            }, attempt.expiresAt - Date.now());
            unrefTimer(attempt.expiry);
            const page = new URL("/auth/device", this.getConfig().appOrigin!);
            page.searchParams.set("approvalId", started.approvalId);
            page.hash = local.fragment;
            await this.deps.openExternal(page.href).catch(() => {
                // quiet: the sheet offers the link when no browser opens. Never log the fragment.
            });
            this.guard(attempt);
            this.schedule(attempt, daemon, started);
            return { attemptId, verificationUrl: page.href, userCode: local.userCode, expiresAt: attempt.expiresAt };
        } catch (err) {
            if (attempt.generation === this.generation) this.invalidate();
            throw err;
        }
    }

    private schedule(attempt: Attempt, daemon: LocalDaemon, started: DeviceStartAnswer): void {
        attempt.poll = setTimeout(() => {
            if (!this.current(attempt)) return;
            void this.check(attempt, daemon, started).catch((err: unknown) => {
                if (this.current(attempt)) this.finish(attempt, { status: "failed", error: err instanceof Error ? err.message : t("account.signInFailed") });
            });
        }, this.deps.pollIntervalMs ?? POLL_INTERVAL_MS);
        unrefTimer(attempt.poll);
    }

    private finish(attempt: Attempt, value: CloudSignInPollResult): void {
        if (!this.current(attempt)) return;
        this.invalidate();
        this.result = { attemptId: attempt.attemptId, value };
    }

    private async check(attempt: Attempt, daemon: LocalDaemon, started: DeviceStartAnswer): Promise<void> {
        const { signal } = attempt.controller;
        const poll = await this.request(pollAnswer, `/v1/auth/device/poll?approvalId=${started.approvalId}`, {
            headers: { "X-Poll-Token": started.pollToken }, signal,
        }, "public");
        this.guard(attempt);
        if (poll.status === "pending") return this.schedule(attempt, daemon, started);
        if (poll.status !== "approved") return this.finish(attempt, { status: poll.status });
        const { sessionToken, sessionId, expiresAt, linkAnswer } = poll;
        if (!sessionToken || !sessionId || !expiresAt || expiresAt <= Date.now()) throw new Error(t("account.signInExpired"));
        const session: StoredCloudSession = { version: 1, origin: this.requireOrigin(), sessionToken, sessionId, expiresAt };
        const state = await this.request(accountState, "/v1/account", { signal }, session);
        this.guard(attempt);
        if (state.session.id !== sessionId) throw new Error(t("account.errors.signedOut"));
        let linkError: string | undefined;
        try {
            if (!linkAnswer || linkAnswer.approvalId !== started.approvalId) throw new Error(t("account.errors.linkNotSigned"));
            await this.link(attempt, daemon, session, state.account.id, linkAnswer);
        } catch (err) {
            // quiet: the signed-in account is usable. The sheet reports the separate link failure.
            linkError = err instanceof Error ? err.message : t("account.linkFailed");
        }
        this.guard(attempt);
        if (expiresAt <= Date.now()) throw new Error(t("account.signInExpired"));
        const replaced = this.readSession();
        this.saveSession(session);
        this.finish(attempt, { status: "approved", ...(linkError && { linkError }) });
        this.onStateChanged(this.forShell(state));
        // signing in again replaces the session this desktop held; Cloud ends that one too
        if (replaced && replaced.sessionId !== sessionId) {
            await this.request(okAnswer, "/v1/auth/logout", { method: "POST" }, replaced).catch(() => {
                // quiet: the new session works; one Cloud didn't end stays in Sessions, where it can be signed out
            });
        }
    }

    private async link(attempt: Attempt, daemon: LocalDaemon, session: StoredCloudSession, accountId: string, answer: LinkAnswer): Promise<void> {
        const { signal } = attempt.controller;
        const finished = await this.local(daemon, "link/finish", finishAnswer, {
            answer, accountId,
        }, signal);
        this.guard(attempt);
        const listed = await this.request(object({ computerId: id, linkId: id, meshId: id }), "/v1/computers/link", {
            method: "POST", signal, body: JSON.stringify({ ...finished.listing, endorsement: finished.endorsement }),
        }, session);
        this.guard(attempt);
        if (listed.computerId !== finished.listing.computerId || listed.linkId !== finished.listing.linkId || listed.meshId !== finished.meshId) {
            throw new Error(t("account.errors.reauth"));
        }
    }

    pollSignIn(attemptId: string): CloudSignInPollResult {
        if (this.attempt?.attemptId === attemptId && this.current(this.attempt)) return { status: "pending" };
        if (this.result?.attemptId !== attemptId) return { status: "expired" };
        const { value } = this.result;
        this.result = undefined;
        return value;
    }

    cancelSignIn(attemptId: string): void {
        if (this.attempt?.attemptId === attemptId || this.result?.attemptId === attemptId) this.invalidate();
    }

    async signOut(): Promise<void> {
        this.invalidate();
        const session = this.readSession();
        this.clearSession();
        this.onStateChanged(null);
        if (session) await this.request(okAnswer, "/v1/auth/logout", { method: "POST" }, session);
    }

    async localState(): Promise<LocalCloudState> {
        const daemon = await (this.deps.localDaemon ?? poolDaemon)();
        const status = await this.local(daemon, "status", localStatus);
        return {
            meshId: status.meshId, linked: status.linked, needsEndorsement: status.needsEndorsement, rotationProblem: status.rotationProblem,
            controllers: status.controllers.map((c) => c.credentialId),
            grants: status.grants.filter((g) => !g.revoked && g.expiresAt > Date.now()).map(({ grantId, clientName, expiresAt }) => ({ grantId, clientName, expiresAt })),
        };
    }

    async performAction(req: CloudActionRequest): Promise<CloudActionAnswer> {
        this.requireOrigin();
        const app = this.getConfig().appOrigin!;
        const generation = this.sessionGeneration;
        const guard = () => {
            if (this.sessionGeneration !== generation) throw new Error(t("account.errors.signedOut"));
        };
        switch (req.kind) {
            case "billing.subscribe":
            case "billing.cancel":
            case "billing.resume":
            case "session.rename":
            case "session.revoke": {
                const rename = req.kind === "session.rename";
                const sessions = rename || req.kind === "session.revoke";
                const path = sessions ? `/v1/account/sessions/${encodeURIComponent(req.sessionId)}` : `/v1/billing/${req.kind.slice(8)}`;
                const { kind: _kind, ...fields } = req;
                const result = await this.request(changedState, path, {
                    method: sessions ? (rename ? "PATCH" : "DELETE") : "POST",
                    body: sessions ? (rename ? JSON.stringify({ name: req.name }) : undefined) : JSON.stringify(fields),
                });
                guard();
                const state = this.forShell(result.state);
                this.onStateChanged(state);
                return { state };
            }
            case "billing.paymentPortal": {
                const result = await this.request(portalAnswer, "/v1/billing/payment-portal", { method: "POST" });
                guard();
                const url = billingUrl(result.url, [app], "portal");
                if (!url) throw new Error(t("account.portalFailed"));
                await this.deps.openExternal(url);
                return null;
            }
            case "mesh.unlink": {
                const daemon = await (this.deps.localDaemon ?? poolDaemon)();
                const status = await this.local(daemon, "status", localStatus);
                guard();
                if (!status.linked || status.meshId !== req.meshId) throw new Error(t("account.errors.stale"));
                const result = await this.local(daemon, "unlink", object({ ok: bool, cloud: object({ ok: bool, error: optional(text(500)) }) }), {});
                if (!result.ok || !result.cloud.ok) throw new Error(t("account.errors.offline"));
                return null;
            }
            case "passkey.remove": {
                const daemon = await (this.deps.localDaemon ?? poolDaemon)();
                guard();
                await this.local(daemon, "passkeys/remove", object({ ok: bool, epoch: int(0) }), {
                    credentialId: credentialId(req.credentialId, "credentialId"),
                });
                return null;
            }
            case "mcp.revokeGrant": {
                const daemon = await (this.deps.localDaemon ?? poolDaemon)();
                guard();
                await this.local(daemon, "grants/revoke", okAnswer, { grantId: id(req.grantId, "grantId") });
                guard();
                await this.request(okAnswer, `/v1/mcp/grants/${req.grantId}`, { method: "DELETE" });
                return null;
            }
            case "openAccountInBrowser": {
                const url = new URL(req.path || "/", app);
                if (url.origin !== app || url.username || url.password) throw new Error(t("account.errors.wrongSignInPage"));
                await this.deps.openExternal(url.href);
                return null;
            }
        }
    }

    dispose(): void {
        this.invalidate();
    }
}

let singleton: DesktopCloudManager | null = null;

export function desktopCloudManager(openExternal: (url: string) => Promise<void>, sessionDir?: () => string): DesktopCloudManager {
    singleton ??= new DesktopCloudManager({
        sessionDir: sessionDir ?? (() => getLocalDir()),
        openExternal,
    });
    return singleton;
}
