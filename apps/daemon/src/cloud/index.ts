// Daemon Cloud runtime coordinator: owns CloudTrustStore (the only keeper of
// what this computer trusts), CloudRelayClient, CloudMeshSync and CloudMeshLink
// (which has Cloud list the paired computers), takes this computer's listing
// off each Cloud it's no longer linked to, and serves the local
// host-authenticated /cloud/* routes the desktop app links, unlinks and
// inspects trust with.

import { CloudContractError, type Codec, credentialId, decode, id, object, origin, parseJson, text, type Untrusted, Verified, untrusted } from "@mileniumhq/paperapi/cloud/trust";
import type * as http from "http";
import { logger } from "../core/logger";
import type { PaperCraneAuth } from "../security/auth";
import { isMainBearer } from "../server/davAuth";
import type { BlocksMcp } from "../mcp/server";
import type { CloudFacts } from "../peers/cloudLine";
import type { Peers } from "../peers/peers";
import { CloudTrustStore, TrustRefusal } from "./trustStore";
import { CloudRelayClient } from "./relayClient";
import { createRemoteTunnelHandlers, type OpenRemoteChannel } from "./remoteDispatch";
import { CloudMeshSync, type Listing } from "./meshSync";
import { type CloudFetch, CloudMeshLink, CloudRefused, cloudRefusal } from "./meshLink";
import { PAPERCRANE_VERSION } from "../system/discovery";
import { unrefTimer } from "../core/storage";

export const CLOUD_HTTP_PREFIX = "/cloud/";
const MAX_LOCAL_BODY = 256 * 1024;
const CLOUD_TIMEOUT_MS = 20_000;
const LEAVE_RETRY_MS = 30_000;
const LEAVE_RETRY_MAX_MS = 30 * 60_000;

// what the desktop sends each local route; the link answer is Cloud's and stays Untrusted
const startBody = object({ cloudOrigin: origin, appOrigin: origin });
const finishBody = object({ answer: ((value) => untrusted(value)) as Codec<Untrusted>, accountId: text(200) });
const removeBody = object({ credentialId });
const revokeBody = object({ grantId: id });
const emptyBody = object({});

export interface DaemonCloudOptions {
    dir: string;
    peers: Peers;
    mcp: BlocksMcp;
    /** installed panels, whose assets the relay serves */
    panelsDir: string;
    /** opens an in-process channel for a remote operator (setupWebSocketServer's) */
    openRemoteChannel: OpenRemoteChannel;
    fetchImpl?: CloudFetch;
}

export class DaemonCloud {
    readonly trustStore: CloudTrustStore;
    readonly relay: CloudRelayClient;
    readonly meshSync: CloudMeshSync;
    readonly meshLink: CloudMeshLink;
    private readonly fetchImpl: CloudFetch;
    private started = false;
    private stopListening: (() => void) | null = null;
    /** the link the relay and mesh sync run for, or "" while they're off */
    private online = "";
    /** leaves run one at a time, so a Cloud is never left twice at once */
    private leaving: Promise<unknown> = Promise.resolve();
    private leaveRetry: ReturnType<typeof setTimeout> | null = null;
    private leaveFailures = 0;

    constructor(private readonly opts: DaemonCloudOptions) {
        this.trustStore = new CloudTrustStore(opts.dir, opts.peers.linkPort());
        this.fetchImpl = opts.fetchImpl ?? fetch;

        this.relay = new CloudRelayClient({
            trustStore: this.trustStore,
            handlers: createRemoteTunnelHandlers({ panelsDir: opts.panelsDir, openRemoteChannel: opts.openRemoteChannel, mesh: opts.peers }),
            mcp: opts.mcp,
        });

        this.meshLink = new CloudMeshLink({
            trustStore: this.trustStore,
            own: async () => ({ name: opts.peers.ownName(), cloud: await this.ownCloud() }),
            computers: () => opts.peers.cloudComputers(),
            fetchImpl: this.fetchImpl,
        });
        // Cloud takes this computer's token only once the desktop has listed it
        // under the owner's account: a relay that connected is the sign the
        // mesh can be listed, so it's listed only while the relay is up
        this.relay.on("connected", () => this.meshLink.start());
        this.relay.on("disconnected", () => this.meshLink.stop());
        this.meshSync = new CloudMeshSync({
            dir: opts.dir,
            trustStore: this.trustStore,
            getLocalFacts: () => opts.peers.sharedLines(),
            mergePeerFacts: (lines) => opts.peers.mergeSharedLines(lines),
            computers: () => opts.peers.cloudComputers(),
            fetchImpl: this.fetchImpl,
        });
    }

    start(): void {
        if (this.started) return;
        this.started = true;
        // the trust store tells of changes the paired list brings too: computers, and the link lines
        this.stopListening = this.trustStore.onChange(() => this.follow());
        this.trustStore.ready()
            .then(async () => {
                if (!this.started) return;
                // what peers list this computer in Cloud with carries its identity key
                this.opts.peers.setOwnCloud(await this.ownCloud());
                this.follow();
            })
            .catch((err) => {
                // quiet: the failure stands: Cloud stays off, and every /cloud/* route answers it to the app
                logger.error("[DaemonCloud] this computer's Cloud trust didn't load; Cloud stays off:", err);
            });
    }

    /** what Cloud lists this computer with, and paired computers hand on */
    private async ownCloud(): Promise<CloudFacts> {
        const identity = await this.trustStore.getIdentityKeyPair();
        return {
            identityPublicKey: identity.publicKeyBase64Url,
            daemonTokenHash: this.trustStore.daemonTokenHash(),
            sealPublicKey: this.trustStore.sealKey().publicKey,
            os: process.platform,
            arch: process.arch,
            daemonVersion: PAPERCRANE_VERSION,
        };
    }

    stop(): void {
        this.started = false;
        this.stopListening?.();
        this.stopListening = null;
        if (this.leaveRetry) clearTimeout(this.leaveRetry);
        this.leaveRetry = null;
        this.goOffline();
    }

    /** After any change to the link or the list: list the computers, and run Cloud for the link as it stands. */
    private follow(): void {
        if (!this.started) return;
        void this.followLink().catch((err) => {
            // quiet: the next change tries again, and status shows Cloud as offline meanwhile
            logger.warn("[DaemonCloud] Cloud didn't follow the link:", err instanceof Error ? err.message : String(err));
        });
    }

    private async followLink(): Promise<void> {
        await this.trustStore.ready();
        const link = await this.trustStore.link();
        if (!this.started) return;
        void this.meshLink.check();
        // versions that can't be read keep Cloud off: every /cloud/* route answers why
        if (this.meshSync.unreadable) return;
        const linkedTo = link?.target.cloudOrigin ?? null;
        if (link) this.meshSync.listedWith({ cloudOrigin: link.target.cloudOrigin, meshId: link.meshId });
        if (this.meshSync.listings().some((l) => l.cloudOrigin !== linkedTo)) void this.leave();
        // a new link runs under a new linkId; a change of passkeys within one is the relay's to follow
        const want = link?.linkId ?? "";
        // what changed reaches computers that meet this one only through Cloud
        if (want === this.online) return this.meshSync.syncSoon();
        this.goOffline();
        if (!want) return;
        this.online = want;
        this.relay.reconnectNow();
        this.meshSync.start();
    }

    private goOffline(): void {
        this.online = "";
        this.meshLink.stop();
        this.relay.stop();
        this.meshSync.stop();
    }

    /** the Cloud the paired computers are linked to, or null. Only after ready(). */
    private linkedOrigin(): string | null {
        return this.trustStore.linkedOrigin();
    }

    /**
     * Takes this computer's listing off every Cloud it's listed with but no
     * longer linked to, leaving its facts there first so computers that only
     * meet through that Cloud learn of the unlink. Failures are retried with backoff
     * and returned by Cloud.
     */
    private leave(): Promise<Map<string, string>> {
        const pass = this.leaving.then(() => this.leaveOnce());
        // quiet: the caller gets the failure through `pass`; the queue only waits for it
        this.leaving = pass.catch(() => undefined);
        return pass;
    }

    private async leaveOnce(): Promise<Map<string, string>> {
        const failed = new Map<string, string>();
        for (const listing of this.meshSync.listings()) {
            if (!this.started || listing.cloudOrigin === this.linkedOrigin()) continue;
            try {
                await this.leaveCloud(listing);
                this.meshSync.left(listing.cloudOrigin);
            } catch (err) {
                // quiet: retried below with backoff, and /cloud/unlink reports it to the app
                logger.warn(`[DaemonCloud] this computer's listing didn't come off ${listing.cloudOrigin}:`, err instanceof Error ? err.message : String(err));
                failed.set(listing.cloudOrigin, err instanceof Error ? err.message : String(err));
            }
        }
        if (failed.size === 0) {
            this.leaveFailures = 0;
        } else if (this.started && !this.leaveRetry) {
            const wait = Math.min(LEAVE_RETRY_MS * 2 ** this.leaveFailures++, LEAVE_RETRY_MAX_MS);
            this.leaveRetry = setTimeout(() => {
                this.leaveRetry = null;
                void this.leave();
            }, wait);
            unrefTimer(this.leaveRetry);
        }
        return failed;
    }

    /**
     * Leaves this computer's facts, the unlink among them, under the mesh id it
     * was listed with, then takes the listing off. A 401 means Cloud no longer
     * knows this computer: its listing is already off. Cloud refusing the facts
     * otherwise doesn't hold the leave up; no answer, or a 5xx, is tried again.
     */
    private async leaveCloud(listing: Listing): Promise<void> {
        try {
            await this.meshSync.pushNow(listing);
        } catch (err) {
            if (!(err instanceof CloudRefused) || err.status >= 500) throw err;
            if (err.status === 401) return;
            // quiet: Cloud won't keep the facts; the leave goes on, and computers that meet directly still learn of it
            logger.warn(`[DaemonCloud] ${listing.cloudOrigin} didn't keep this computer's facts:`, err.message);
        }
        // linked again to this Cloud while the facts went up: the listing stays
        if (listing.cloudOrigin === this.linkedOrigin()) return;
        const res = await this.fetchImpl(`${listing.cloudOrigin}/v1/computers/${encodeURIComponent(this.trustStore.computerId())}`, {
            method: "DELETE",
            redirect: "error",
            headers: { Authorization: `Bearer ${this.trustStore.daemonToken()}` },
            signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS),
        });
        if (!res.ok && res.status !== 401) throw await cloudRefusal(res);
        await res.body?.cancel();
    }

    async status() {
        await this.trustStore.ready();
        const identity = await this.trustStore.getIdentityKeyPair();
        const link = await this.trustStore.link();
        return {
            linked: link !== null,
            connected: this.relay.isConnected(),
            computerId: this.trustStore.computerId(),
            identityPublicKey: identity.publicKeyBase64Url,
            meshId: link?.meshId ?? null,
            linkId: link?.linkId ?? null,
            link: link && { cloudOrigin: link.target.cloudOrigin, appOrigin: link.target.appOrigin, accountId: link.target.accountId },
            controllers: (link?.passkeys ?? []).map((c) => ({ credentialId: c.credentialId })),
            grants: this.trustStore.grants(),
        };
    }

    /**
     * Checks the link answer Cloud relayed against the secret this computer
     * made at start, and links every paired computer. The desktop then has
     * Cloud list this computer under the owner's account with what this
     * returns: the passkey's endorsement of the computers its touch covered.
     */
    private async finishLink(body: { answer: Untrusted; accountId: string }) {
        const approval = await this.trustStore.finishLink(body.answer, body.accountId);
        const listing = await this.meshLink.ownListing();
        return { meshId: listing.meshId, listing, endorsement: Verified.expect(approval, "link_approval").endorsement };
    }

    /**
     * Unlinks every paired computer at once. The unlink stands whatever Cloud
     * says; this computer then leaves Cloud (see leave), and what Cloud
     * answered is only reported.
     */
    private async unlink(): Promise<{ ok: true; cloud: { ok: true } | { ok: false; error: string } }> {
        const before = await this.trustStore.link();
        this.trustStore.unlink();
        if (!before) return { ok: true, cloud: { ok: true } };
        const error = (await this.leave()).get(before.target.cloudOrigin);
        return { ok: true, cloud: error === undefined ? { ok: true } : { ok: false, error } };
    }

    /** Handles local host-authenticated HTTP control routes under /cloud/*. */
    serveLocalHttp(auth: PaperCraneAuth, req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
        if (!isMainBearer(auth, req)) {
            res.writeHead(401, {
                "Content-Type": "application/json",
                "WWW-Authenticate": 'Bearer realm="Paperboard Server"',
            });
            res.end(JSON.stringify({ error: "unauthorized", message: "Unauthorized" }));
            return;
        }

        const sendJson = (status: number, body: unknown) => {
            if (res.headersSent || res.destroyed) return;
            const raw = JSON.stringify(body);
            res.writeHead(status, {
                "Content-Type": "application/json",
                "Content-Length": String(Buffer.byteLength(raw)),
            });
            res.end(raw);
        };

        const run = async () => {
            await this.trustStore.ready();
            if (this.meshSync.unreadable) throw this.meshSync.unreadable;
            const method = (req.method || "GET").toUpperCase();
            if (pathname === "/cloud/status" && method === "GET") {
                sendJson(200, await this.status());
                return;
            }
            if (method !== "POST") {
                sendJson(404, { error: "not_found", message: "Not found" });
                return;
            }
            const body = parseJson(await readBody(req), MAX_LOCAL_BODY);
            switch (pathname) {
                case "/cloud/link/start":
                    sendJson(200, await this.trustStore.startLink(decode(startBody, body)));
                    return;
                case "/cloud/link/finish":
                    sendJson(200, await this.finishLink(decode(finishBody, body)));
                    return;
                case "/cloud/unlink":
                    decode(emptyBody, body);
                    sendJson(200, await this.unlink());
                    return;
                case "/cloud/passkeys/remove":
                    this.trustStore.removePasskey(decode(removeBody, body).credentialId);
                    sendJson(200, { ok: true });
                    return;
                case "/cloud/grants/revoke":
                    this.trustStore.revokeGrant(decode(revokeBody, body).grantId);
                    sendJson(200, { ok: true });
                    return;
            }
            sendJson(404, { error: "not_found", message: "Not found" });
        };

        void run().catch((err) => {
            // quiet: the desktop shows the refusal it gets back
            logger.warn("[DaemonCloud] local control request failed:", err);
            const error = err instanceof TrustRefusal || err instanceof CloudContractError ? err.code : "bad_request";
            sendJson(400, { error, message: err instanceof Error ? err.message : String(err) });
        });
    }
}

/** the request body as text, refused past MAX_LOCAL_BODY; an empty body reads as {} */
function readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_LOCAL_BODY) {
                reject(new CloudContractError("too_large", "$"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8").trim() || "{}"));
        req.on("error", reject);
    });
}
