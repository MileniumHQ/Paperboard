// Desktop main-process Paperboard Cloud session manager & API proxy.
//
// - Reads Cloud origin ONLY from build-time config (shared/cloudConfig.ts).
// - Persists desktop Bearer session securely in userData with 0600 permissions so
//   users stay signed in across app restarts.
// - Never exposes sessionToken or pollToken to the renderer process.
// - Handles device-flow sign-in (opening verificationUrl in default browser;
//   main alone polls Cloud and the renderer reads what it found), authenticated
//   desktop actions, and linking this computer as part of signing in: the
//   passkey that approves the sign-in in the browser signs the daemon's
//   challenge too, and the daemon pins only that passkey. The daemon then
//   links the computers paired with it (daemon/cloud/peerLink.ts).

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";
import type {
    CloudAccountState,
    CloudDeviceApprovalPoll,
    CloudDeviceApprovalStart,
    CloudDeviceLinkProof,
} from "@mileniumhq/paperapi/cloud";
import { ensurePrivateDir, getLocalDir } from "daemon/core/paths";
import { isRecord, readStateFileSync, unrefTimer, writeJsonAtomicSync } from "daemon/core/storage";
import { logger } from "daemon/core/logger";
import { PAPERCRANE_VERSION } from "daemon/system/discovery";
import { getCloudConfig, type CloudConfig } from "../../shared/cloudConfig";
import { cloudErrorMessage } from "../../shared/cloudErrors";
import { t } from "../../shared/lang";
import type {
    CloudActionAnswer,
    CloudActionRequest,
    CloudSignInPollResult,
    CloudSignInStartResult,
} from "../../shared/shellContract";
import { checkCloudAnswer } from "../../shared/cloudAnswer";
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

interface PendingApproval {
    approvalId: string;
    pollToken: string;
    expiresAt: number;
    /** what main last heard from Cloud; an ended one stays readable until the code expires */
    status: CloudSignInPollResult["status"];
    /** why this computer didn't link, though the sign-in went through */
    linkError?: string;
    /** the computer whose link challenge the approval signs */
    daemon: LocalDaemon;
    /** the hash of the daemon token that computer links with; the token itself never leaves it */
    daemonTokenHash: string;
    timer: ReturnType<typeof setInterval> | null;
    checking: boolean;
}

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
    onStateChanged?: (state: CloudAccountState | null) => void;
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
    private readonly pending = new Map<string, PendingApproval>();
    private readonly fetchImpl: typeof fetch;
    private readonly onStateChanged: (state: CloudAccountState | null) => void;

    constructor(private readonly deps: DesktopCloudDeps) {
        this.fetchImpl = deps.fetchImpl ?? fetch;
        this.onStateChanged = deps.onStateChanged ?? ((state) => pushToShells("cloud-state-changed", state));
    }

    getConfig(): CloudConfig {
        return getCloudConfig(this.deps.originOverride, this.deps.appOriginOverride);
    }

    /** A call to the local daemon's Cloud routes, with its own credential. */
    private localFetch(daemon: LocalDaemon, route: string, init: RequestInit = {}): Promise<Response> {
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${daemon.token}`);
        return this.fetchImpl(`http://127.0.0.1:${daemon.port}/cloud/${route}`, {
            ...init,
            headers,
            signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS),
        });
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
        if (process.platform !== "win32") {
            try {
                fs.chmodSync(file, 0o600);
            } catch {
                // quiet: best-effort permission tightening
            }
        }
    }

    private clearSession(): void {
        const file = this.sessionFilePath();
        try {
            fs.unlinkSync(file);
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
                logger.warn("[Cloud] failed to remove session file:", err);
            }
        }
    }

    private async cloudFetch<T>(
        endpointPath: string,
        init: RequestInit & { requireAuth?: boolean } = {},
    ): Promise<T> {
        const origin = this.requireOrigin();
        const headers = new Headers(init.headers);
        if (init.body && !headers.has("Content-Type")) {
            headers.set("Content-Type", "application/json");
        }
        if (init.requireAuth !== false) {
            const session = this.readSession();
            if (!session) {
                throw new Error(t("account.errors.signedOut"));
            }
            headers.set("Authorization", `Bearer ${session.sessionToken}`);
        }
        // one deadline covers the answer and its body
        const signal = AbortSignal.timeout(this.deps.requestTimeoutMs ?? CLOUD_TIMEOUT_MS);
        let res: Response;
        try {
            res = await this.fetchImpl(`${origin}${endpointPath}`, { ...init, headers, signal });
        } catch (err) {
            logger.warn("[Cloud] request failed:", err);
            throw new Error(t("account.errors.offline"));
        }
        if (!res.ok) {
            let code = `http_${res.status}`;
            try {
                const body = (await res.json()) as { error?: string };
                if (typeof body.error === "string" && body.error) code = body.error;
            } catch {
                // quiet: a body that isn't JSON is said by its status
            }
            // only the session ending signs out; another 401 (a passkey that didn't verify) is that request's error
            if (res.status === 401 && code === "unauthenticated" && init.requireAuth !== false) {
                this.clearSession();
                this.onStateChanged(null);
                throw new Error(t("account.errors.signedOut"));
            }
            throw new Error(cloudErrorMessage(res.status, code));
        }
        if (res.status === 204) return undefined as T;
        try {
            return (await res.json()) as T;
        } catch (err) {
            if (!signal.aborted) throw err;
            logger.warn("[Cloud] answer timed out:", err);
            throw new Error(t("account.errors.offline"));
        }
    }

    private async accountFetch<T extends CloudAccountState | { state: CloudAccountState }>(
        path: string, init: RequestInit,
    ): Promise<T> {
        const result = await this.cloudFetch<T>(path, init);
        checkCloudAnswer(result);
        return result;
    }

    /** Fetches current CloudAccountState, or null if Cloud is disabled or user is signed out. */
    async getState(): Promise<CloudAccountState | null> {
        const cfg = this.getConfig();
        if (!cfg.enabled || !cfg.origin) return null;
        const session = this.readSession();
        if (!session) return null;
        try {
            return await this.accountFetch<CloudAccountState>("/v1/account", { method: "GET" });
        } catch (err) {
            if (!this.readSession()) return null;
            throw err;
        }
    }

    /**
     * Starts phishing-resistant device-flow sign-in and tries to open
     * verificationUrl in the default browser; the sheet shows it too. The
     * approval carries this computer's link challenge, so the passkey that
     * approves it links the computer too.
     */
    async startSignIn(): Promise<CloudSignInStartResult> {
        const origin = this.requireOrigin();
        const daemon = await (this.deps.localDaemon ?? poolDaemon)();
        const challengeRes = await this.localFetch(daemon, "link/challenge", { method: "POST" });
        if (!challengeRes.ok) throw new Error(t("account.errors.computerStatus", { status: challengeRes.status }));
        const { challenge, daemonTokenHash } = await challengeRes.json() as { challenge: string; daemonTokenHash: string };
        const started = await this.cloudFetch<CloudDeviceApprovalStart>("/v1/auth/device/start", {
            method: "POST",
            requireAuth: false,
            body: JSON.stringify({
                deviceName: os.hostname(),
                kind: "desktop",
                linkChallenge: challenge,
            }),
        });

        // Validate verificationUrl points to the build-time Cloud origin before opening it.
        const parsedVerifyUrl = new URL(started.verificationUrl);
        if (parsedVerifyUrl.origin !== origin) {
            throw new Error(t("account.errors.wrongSignInPage"));
        }

        this.pruneApprovals();
        const entry: PendingApproval = {
            approvalId: started.approvalId,
            pollToken: started.pollToken,
            expiresAt: started.expiresAt,
            status: "pending",
            daemon,
            daemonTokenHash,
            timer: null,
            checking: false,
        };
        this.pending.set(started.approvalId, entry);

        // main alone asks Cloud, until approved, denied, or expired
        entry.timer = setInterval(() => {
            void this.checkApproval(entry).catch((err) => {
                // quiet: a failed check is retried on the next tick, and the code's expiry ends them
                logger.warn("[Cloud] sign-in check failed:", err instanceof Error ? err.message : String(err));
            });
        }, this.deps.pollIntervalMs ?? POLL_INTERVAL_MS);
        unrefTimer(entry.timer);

        await this.deps.openExternal(started.verificationUrl).catch((err) => {
            // quiet: the sheet shows the link to open or copy when no browser opens
            logger.warn("[Cloud] couldn't open the sign-in link:", err instanceof Error ? err.message : String(err));
        });

        return {
            approvalId: started.approvalId,
            userCode: started.userCode,
            verificationUrl: started.verificationUrl,
            expiresAt: started.expiresAt,
        };
    }

    private endApproval(entry: PendingApproval, status: CloudSignInPollResult["status"], linkError?: string): void {
        if (entry.timer) clearInterval(entry.timer);
        entry.timer = null;
        entry.status = status;
        entry.linkError = linkError;
    }

    // ended sign-ins are kept until their code expires, so a late read still finds them
    private pruneApprovals(): void {
        const now = Date.now();
        for (const [id, entry] of this.pending) {
            if (entry.status !== "pending" && entry.expiresAt <= now) this.pending.delete(id);
        }
    }

    private async checkApproval(entry: PendingApproval): Promise<void> {
        if (entry.checking || entry.status !== "pending") return;
        if (entry.expiresAt <= Date.now()) {
            this.endApproval(entry, "expired");
            return;
        }
        // one check at a time, linking included: the session is handed out once
        entry.checking = true;
        try {
            await this.checkApprovalOnce(entry);
        } finally {
            entry.checking = false;
        }
    }

    private async checkApprovalOnce(entry: PendingApproval): Promise<void> {
        const origin = this.requireOrigin();
        const poll = await this.cloudFetch<CloudDeviceApprovalPoll>(
            `/v1/auth/device/poll?approvalId=${encodeURIComponent(entry.approvalId)}`,
            {
                method: "GET",
                requireAuth: false,
                headers: { "X-Poll-Token": entry.pollToken },
            },
        );
        // signed out or started over meanwhile
        if (this.pending.get(entry.approvalId) !== entry || entry.status !== "pending") return;

        if (poll.status === "approved") {
            if (!poll.sessionToken || !poll.sessionId) throw new Error("Cloud approved the sign-in without a session");
            this.saveSession({
                version: 1,
                origin,
                sessionToken: poll.sessionToken,
                sessionId: poll.sessionId,
                expiresAt: poll.expiresAt ?? Date.now() + 30 * 24 * 60 * 60 * 1000,
            });
            let linkError: string | undefined;
            try {
                if (!poll.linkProof) throw new Error(t("account.errors.linkNotSigned"));
                await this.linkComputer(entry, poll.linkProof);
            } catch (err) {
                // quiet: signed in either way; the sheet shows why the computer didn't link
                linkError = err instanceof Error ? err.message : String(err);
                logger.warn("[Cloud] couldn't link this computer after sign-in:", linkError);
            }
            if (this.pending.get(entry.approvalId) !== entry) return;
            this.endApproval(entry, "approved", linkError);
            try {
                this.onStateChanged(await this.getState());
            } catch (err) {
                // quiet: signed in; the account menu loads the account itself and shows why it can't
                logger.warn("[Cloud] failed to fetch state after sign-in:", err);
            }
            return;
        }
        if (poll.status === "denied" || poll.status === "expired") this.endApproval(entry, poll.status);
    }

    /** What main last heard about a sign-in; it never asks Cloud itself. */
    pollSignIn(approvalId: string): CloudSignInPollResult {
        const entry = this.pending.get(approvalId);
        if (!entry) return { status: "expired" };
        if (entry.status === "pending" && !entry.checking && entry.expiresAt <= Date.now()) this.endApproval(entry, "expired");
        return { status: entry.status, ...(entry.linkError && { linkError: entry.linkError }) };
    }

    private dropApprovals(): void {
        for (const entry of this.pending.values()) this.endApproval(entry, "expired");
        this.pending.clear();
    }

    async signOut(): Promise<void> {
        const session = this.readSession();
        if (session && this.getConfig().enabled) {
            try {
                await this.cloudFetch<unknown>("/v1/auth/logout", { method: "POST" });
            } catch (err) {
                // quiet: always clear local session even if Cloud is unreachable
                logger.warn("[Cloud] logout request failed (clearing local session anyway):", err);
            }
        }
        this.dropApprovals();
        this.clearSession();
        this.onStateChanged(null);
    }

    async performAction(req: CloudActionRequest): Promise<CloudActionAnswer> {
        const origin = this.requireOrigin();
        switch (req.kind) {
            case "billing.subscribe": {
                const res = await this.accountFetch<{ state: CloudAccountState }>("/v1/billing/subscribe", {
                    method: "POST",
                    body: JSON.stringify({ planId: req.planId, revision: req.revision }),
                });
                this.onStateChanged(res.state);
                return { state: res.state };
            }
            case "billing.cancel": {
                const res = await this.accountFetch<{ state: CloudAccountState }>("/v1/billing/cancel", {
                    method: "POST",
                    body: JSON.stringify({ revision: req.revision }),
                });
                this.onStateChanged(res.state);
                return { state: res.state };
            }
            case "billing.resume": {
                const res = await this.accountFetch<{ state: CloudAccountState }>("/v1/billing/resume", {
                    method: "POST",
                    body: JSON.stringify({ revision: req.revision }),
                });
                this.onStateChanged(res.state);
                return { state: res.state };
            }
            case "billing.paymentPortal": {
                const res = await this.cloudFetch<{ url: string }>("/v1/billing/payment-portal", {
                    method: "POST",
                });
                if (res.url) {
                    const parsed = new URL(res.url);
                    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
                        await this.deps.openExternal(res.url);
                    }
                }
                return null;
            }
            case "session.rename": {
                const res = await this.accountFetch<{ state: CloudAccountState }>(
                    `/v1/account/sessions/${encodeURIComponent(req.sessionId)}`,
                    {
                        method: "PATCH",
                        body: JSON.stringify({ name: req.name }),
                    },
                );
                this.onStateChanged(res.state);
                return { state: res.state };
            }
            case "session.revoke": {
                const res = await this.accountFetch<{ state: CloudAccountState }>(
                    `/v1/account/sessions/${encodeURIComponent(req.sessionId)}`,
                    { method: "DELETE" },
                );
                this.onStateChanged(res.state);
                return { state: res.state };
            }
            case "computer.unlink": {
                await this.cloudFetch<unknown>(
                    `/v1/computers/${encodeURIComponent(req.computerId)}`,
                    { method: "DELETE" },
                );
                // If unlinking this local computer, also clear its local trust store.
                try {
                    const creds = connectionPool.getClient("local").getLocalCredentials();
                    if (creds) {
                        const statusRes = await this.localFetch(creds, "status");
                        if (statusRes.ok) {
                            const localStatus = (await statusRes.json()) as { computerId?: string | null };
                            if (localStatus.computerId === req.computerId) {
                                await this.localFetch(creds, "unlink", { method: "POST" });
                            }
                        }
                    }
                } catch (err) {
                    logger.warn("[Cloud] failed to clear local daemon trust after unlink:", err);
                }
                const refreshed = await this.getState();
                this.onStateChanged(refreshed);
                return null;
            }
            case "mcp.revokeGrant": {
                await this.cloudFetch<unknown>(
                    `/v1/mcp/grants/${encodeURIComponent(req.grantId)}`,
                    { method: "DELETE" },
                );
                const refreshed = await this.getState();
                this.onStateChanged(refreshed);
                return null;
            }
            case "openAccountInBrowser": {
                const subpath = req.path && req.path.startsWith("/") ? req.path : "/";
                await this.deps.openExternal(`${origin}${subpath}`);
                return null;
            }
        }
    }

    /**
     * Links the computer to the account just signed in, pinning only the
     * passkey that signed its challenge as the owner approved the sign-in.
     */
    private async linkComputer(entry: PendingApproval, proof: CloudDeviceLinkProof): Promise<void> {
        const { daemon } = entry;
        const { assertion } = proof;
        const origin = this.requireOrigin();
        const appOrigin = this.getConfig().appOrigin ?? origin;
        const currentSession = this.readSession();
        const accountState = await this.accountFetch<CloudAccountState>("/v1/account", { method: "GET" });
        const passkey = accountState.passkeys.find((key) => key.id === assertion.id);
        if (!passkey) throw new Error(t("account.errors.noPasskeys"));

        const statusRes = await this.localFetch(daemon, "status");
        if (!statusRes.ok) {
            throw new Error(t("account.errors.computerStatus", { status: statusRes.status }));
        }
        const daemonStatus = (await statusRes.json()) as {
            identityPublicKey: string;
            localComputerId: string;
            accountId: string | null;
            meshId?: string | null;
        };

        const computerId = daemonStatus.localComputerId;
        const existingMeshId =
            (daemonStatus.accountId === accountState.account.id && daemonStatus.meshId) ||
            accountState.computers.find((c) => c.meshId)?.meshId ||
            `m-${crypto.randomBytes(8).toString("hex")}`;
        const name = daemon.name || os.hostname();
        // a computer the account already had keeps its Cloud link if this one fails
        const wasLinked = accountState.computers.some((c) => c.id === computerId);

        const linked = await this.cloudFetch<{ computerId: string }>(
            "/v1/computers/link",
            {
                method: "POST",
                body: JSON.stringify({
                    computerId,
                    name,
                    os: process.platform,
                    arch: process.arch,
                    daemonVersion: PAPERCRANE_VERSION,
                    identityPublicKey: daemonStatus.identityPublicKey,
                    daemonTokenHash: entry.daemonTokenHash,
                    pinnedPasskeyCount: 1,
                    meshId: existingMeshId,
                }),
            },
        );

        try {
            if (!currentSession || this.readSession()?.sessionId !== currentSession.sessionId) throw new Error(t("account.errors.signedOut"));
            if (linked.computerId !== computerId) throw new Error(t("account.errors.reauth"));
            const pinRes = await this.localFetch(daemon, "link", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    computerId,
                    accountId: accountState.account.id,
                    cloudOrigin: origin,
                    appOrigin,
                    meshId: existingMeshId,
                    passkey: { id: passkey.id, publicKeyCose: passkey.publicKeyCose, algorithm: passkey.algorithm, name: passkey.name },
                    assertion,
                    approvalNonce: proof.nonce,
                }),
            });
            if (!pinRes.ok) {
                const errText = await pinRes.text().catch(() => {
                    // quiet: body is best-effort context for the error thrown on the next line
                    return "";
                });
                throw new Error(t("account.errors.pinFailed", { status: pinRes.status, detail: errText }));
            }
        } catch (err) {
            // a paired computer linked this new one meanwhile: it is linked after all
            if (!wasLinked && await this.forgetHalfLink(daemon, linked.computerId, accountState.account.id)) return;
            throw err;
        }
    }

    // Cloud listed a computer that never took its link: take it back off, so
    // the account doesn't show one it can't reach. Unlike unlinking it by
    // hand, its paired computers may still link it. A paired computer may have
    // linked it meanwhile: then it stays, and this says true. One that links
    // it between the check and the delete heals itself: the relay hears the
    // refusal, the computer unlinks, and the peer links it again.
    private async forgetHalfLink(daemon: LocalDaemon, computerId: string, accountId: string): Promise<boolean> {
        try {
            const statusRes = await this.localFetch(daemon, "status");
            if (!statusRes.ok) throw new Error(t("account.errors.computerStatus", { status: statusRes.status }));
            const status = (await statusRes.json()) as { linked: boolean; computerId: string | null; accountId: string | null };
            if (status.linked && status.computerId === computerId && status.accountId === accountId) return true;
            await this.cloudFetch<unknown>(`/v1/computers/${encodeURIComponent(computerId)}?unfinished=1`, { method: "DELETE" });
        } catch (err) {
            // quiet: the link's own failure is what the person sees; this one only leaves a stale entry to remove
            logger.warn("[Cloud] couldn't take back a half-made computer link:", err);
        }
        return false;
    }

    dispose(): void {
        this.dropApprovals();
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
