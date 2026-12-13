// Desktop main-process Paperboard Cloud session manager & API proxy.
//
// - Reads Cloud origin ONLY from build-time config (shared/cloudConfig.ts).
// - Persists desktop Bearer session securely in userData with 0600 permissions so
//   users stay signed in across app restarts.
// - Never exposes sessionToken or pollToken to the renderer process.
// - Handles device-flow sign-in (opening verificationUrl in default browser +
//   background polling), authenticated desktop actions, and local daemon mesh
//   linking (pinning only the passkey that signs this daemon’s challenge).

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";
import type {
    CloudAccountState,
    CloudDeviceApprovalPoll,
    CloudDeviceApprovalStart,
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
    CloudLinkMeshArgs,
    CloudLinkMeshResult,
    CloudSignInPollResult,
    CloudSignInStartResult,
} from "../../shared/shellContract";
import { approveComputerLink } from "./cloudPasskey";
import { checkCloudAnswer } from "../../shared/cloudAnswer";
import connectionPool from "./papercrane/ConnectionPool";
import { pushToShells } from "./shellPush";

const CLOUD_SESSION_FILE = "cloud_session.json";
const POLL_INTERVAL_MS = 2_000;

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
    timer: ReturnType<typeof setInterval> | null;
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
    /** Optional callback when account state changes (defaults to pushToShell). */
    onStateChanged?: (state: CloudAccountState | null) => void;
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
        return getCloudConfig(this.deps.originOverride);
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
        let res: Response;
        try {
            res = await this.fetchImpl(`${origin}${endpointPath}`, { ...init, headers });
        } catch (err) {
            logger.warn("[Cloud] request failed:", err);
            throw new Error(t("account.errors.offline"));
        }
        if (res.status === 401 && init.requireAuth !== false) {
            this.clearSession();
            this.onStateChanged(null);
            throw new Error(t("account.errors.signedOut"));
        }
        if (!res.ok) {
            let code = `http_${res.status}`;
            try {
                const body = (await res.json()) as { error?: string };
                if (typeof body.error === "string" && body.error) code = body.error;
            } catch {
                // quiet: a body that isn't JSON is said by its status
            }
            throw new Error(cloudErrorMessage(res.status, code));
        }
        if (res.status === 204) return undefined as T;
        return await res.json() as T;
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

    /** Starts phishing-resistant device-flow sign-in and opens verificationUrl in the default browser. */
    async startSignIn(): Promise<CloudSignInStartResult> {
        const origin = this.requireOrigin();
        const started = await this.cloudFetch<CloudDeviceApprovalStart>("/v1/auth/device/start", {
            method: "POST",
            requireAuth: false,
            body: JSON.stringify({
                deviceName: os.hostname(),
                kind: "desktop",
            }),
        });

        // Validate verificationUrl points to the build-time Cloud origin before opening it.
        const parsedVerifyUrl = new URL(started.verificationUrl);
        if (parsedVerifyUrl.origin !== origin) {
            throw new Error(t("account.errors.wrongSignInPage"));
        }

        const entry: PendingApproval = {
            approvalId: started.approvalId,
            pollToken: started.pollToken,
            expiresAt: started.expiresAt,
            timer: null,
        };
        this.pending.set(started.approvalId, entry);

        // Poll in background until approved, denied, or expired.
        entry.timer = setInterval(() => {
            void this.pollSignIn(started.approvalId)
                .then((res) => {
                    if (res.status !== "pending") {
                        this.stopPending(started.approvalId);
                    }
                })
                .catch((err) => {
                    logger.debug("[Cloud] background device poll error:", err instanceof Error ? err.message : String(err));
                });
        }, POLL_INTERVAL_MS);
        unrefTimer(entry.timer);

        await this.deps.openExternal(started.verificationUrl);

        return {
            approvalId: started.approvalId,
            userCode: started.userCode,
            verificationUrl: started.verificationUrl,
            expiresAt: started.expiresAt,
        };
    }

    private stopPending(approvalId: string): void {
        const entry = this.pending.get(approvalId);
        if (!entry) return;
        if (entry.timer) clearInterval(entry.timer);
        this.pending.delete(approvalId);
    }

    async pollSignIn(approvalId: string): Promise<CloudSignInPollResult> {
        const origin = this.requireOrigin();
        const entry = this.pending.get(approvalId);
        if (!entry) {
            return { status: "expired" };
        }
        if (entry.expiresAt <= Date.now()) {
            this.stopPending(approvalId);
            return { status: "expired" };
        }

        const poll = await this.cloudFetch<CloudDeviceApprovalPoll>(
            `/v1/auth/device/poll?approvalId=${encodeURIComponent(approvalId)}`,
            {
                method: "GET",
                requireAuth: false,
                headers: { "X-Poll-Token": entry.pollToken },
            },
        );

        if (poll.status === "approved" && poll.sessionToken && poll.sessionId) {
            this.stopPending(approvalId);
            this.saveSession({
                version: 1,
                origin,
                sessionToken: poll.sessionToken,
                sessionId: poll.sessionId,
                expiresAt: poll.expiresAt ?? Date.now() + 30 * 24 * 60 * 60 * 1000,
            });
            try {
                const state = await this.getState();
                this.onStateChanged(state);
            } catch (err) {
                logger.warn("[Cloud] failed to fetch state after sign-in:", err);
            }
            return { status: "approved" };
        }

        if (poll.status === "denied" || poll.status === "expired") {
            this.stopPending(approvalId);
        }

        return { status: poll.status };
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
        for (const id of [...this.pending.keys()]) {
            this.stopPending(id);
        }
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
                    const local = connectionPool.getClient("local");
                    const creds = local.getLocalCredentials();
                    if (creds) {
                        const statusRes = await this.fetchImpl(`http://127.0.0.1:${creds.port}/cloud/status`, {
                            headers: { Authorization: `Bearer ${creds.token}` },
                        });
                        if (statusRes.ok) {
                            const localStatus = (await statusRes.json()) as { computerId?: string | null };
                            if (localStatus.computerId === req.computerId) {
                                await this.fetchImpl(`http://127.0.0.1:${creds.port}/cloud/unlink`, {
                                    method: "POST",
                                    headers: { Authorization: `Bearer ${creds.token}` },
                                });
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
     * Links the local daemon (and its mesh) to the signed-in Cloud account,
     * pinning only the passkey that signs this daemon’s challenge.
     */
    async linkLocalMesh(args?: CloudLinkMeshArgs): Promise<CloudLinkMeshResult> {
        const origin = this.requireOrigin();
        const currentSession = this.readSession();
        const accountState = await this.accountFetch<CloudAccountState>("/v1/account", { method: "GET" });
        if (!accountState.passkeys.length) {
            throw new Error(t("account.errors.noPasskeys"));
        }

        const local = connectionPool.getClient("local");
        if (!local.getLocalCredentials()) {
            await local.connect();
        }
        const creds = local.getLocalCredentials();
        if (!creds) {
            throw new Error(t("account.errors.computerNotReady"));
        }

        const statusRes = await this.fetchImpl(`http://127.0.0.1:${creds.port}/cloud/status`, {
            method: "GET",
            headers: { Authorization: `Bearer ${creds.token}` },
        });
        if (!statusRes.ok) {
            throw new Error(t("account.errors.computerStatus", { status: statusRes.status }));
        }
        const daemonStatus = (await statusRes.json()) as {
            identityPublicKey: string;
            localComputerId: string;
            accountId: string | null;
            meshId?: string | null;
        };

        const challengeRes = await this.fetchImpl(`http://127.0.0.1:${creds.port}/cloud/link/challenge`, {
            method: "POST",
            headers: { Authorization: `Bearer ${creds.token}` },
        });
        if (!challengeRes.ok) throw new Error(t("account.errors.computerStatus", { status: challengeRes.status }));
        const { challenge } = await challengeRes.json() as { challenge: string };
        const assertion = await approveComputerLink(origin, challenge, accountState.passkeys.map((key) => key.id));
        if (!currentSession || this.readSession()?.sessionId !== currentSession.sessionId) {
            throw new Error(t("account.errors.signedOut"));
        }
        const passkey = accountState.passkeys.find((key) => key.id === assertion.id);
        if (!passkey) throw new Error(t("account.errors.noPasskeys"));

        const ownComputer = connectionPool.listComputers().find((c) => c.id === "local");
        const computerId = daemonStatus.localComputerId;
        const existingMeshId =
            args?.meshId ||
            (daemonStatus.accountId === accountState.account.id && daemonStatus.meshId) ||
            accountState.computers.find((c) => c.meshId)?.meshId ||
            `m-${crypto.randomBytes(8).toString("hex")}`;
        const name = args?.computerName || ownComputer?.name || os.hostname();

        const linked = await this.cloudFetch<{ computerId: string; daemonToken: string }>(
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
                    pinnedPasskeyCount: 1,
                    meshId: existingMeshId,
                }),
            },
        );

        if (this.readSession()?.sessionId !== currentSession.sessionId) throw new Error(t("account.errors.signedOut"));
        if (linked.computerId !== computerId) throw new Error(t("account.errors.reauth"));
        const pinRes = await this.fetchImpl(`http://127.0.0.1:${creds.port}/cloud/link`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${creds.token}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                computerId,
                accountId: accountState.account.id,
                cloudOrigin: origin,
                daemonToken: linked.daemonToken,
                meshId: existingMeshId,
                passkey: { id: passkey.id, publicKeyCose: passkey.publicKeyCose, algorithm: passkey.algorithm, name: passkey.name },
                assertion,
            }),
        });
        if (!pinRes.ok) {
            const errText = await pinRes.text().catch(() => {
                // quiet: body is best-effort context for the error thrown on the next line
                return "";
            });
            throw new Error(t("account.errors.pinFailed", { status: pinRes.status, detail: errText }));
        }

        const refreshed = await this.accountFetch<CloudAccountState>("/v1/account", { method: "GET" });
        this.onStateChanged(refreshed);

        return {
            computerId,
            meshId: existingMeshId,
            pinnedPasskeyCount: 1,
            state: refreshed,
        };
    }

    dispose(): void {
        for (const id of [...this.pending.keys()]) {
            this.stopPending(id);
        }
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
