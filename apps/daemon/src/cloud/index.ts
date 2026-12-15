// Daemon Cloud runtime coordinator: owns CloudTrustStore (the only keeper of
// what this computer trusts), CloudRelayClient, CloudMeshSync and CloudMeshLink
// (which has Cloud list the mesh's computers), hands the mesh to paired
// computers through Peers, and serves the local host-authenticated /cloud/*
// routes the desktop app links, unlinks and inspects trust with.

import { CloudContractError, type Codec, decode, id, object, origin, parseJson, text, type Untrusted, Verified, untrusted } from "@mileniumhq/paperapi/cloud/trust";
import type * as http from "http";
import { logger } from "../core/logger";
import type { PaperCraneAuth } from "../security/auth";
import { isMainBearer } from "../server/davAuth";
import type { BlocksMcp } from "../mcp/server";
import type { CloudFacts } from "../peers/cloudLine";
import type { Peers } from "../peers/peers";
import { CloudTrustStore, TrustRefusal, computerIdOf } from "./trustStore";
import { CloudRelayClient } from "./relayClient";
import { createRemoteTunnelHandlers, type OpenRemoteChannel } from "./remoteDispatch";
import { CloudMeshSync } from "./meshSync";
import { type CloudFetch, CloudMeshLink, cloudRefusal } from "./meshLink";
import { PAPERCRANE_VERSION } from "../system/discovery";

export const CLOUD_HTTP_PREFIX = "/cloud/";
const MAX_LOCAL_BODY = 256 * 1024;
const CLOUD_TIMEOUT_MS = 20_000;

// what the desktop sends each local route; the link answer is Cloud's and stays Untrusted
const startBody = object({ cloudOrigin: origin, appOrigin: origin });
const finishBody = object({ answer: ((value) => untrusted(value)) as Codec<Untrusted>, accountId: text(200) });
const removeBody = object({ credentialId: text(1024) });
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
    /** what paired computers were last handed, so they're only told of a change */
    private handedOver = "";
    /** the link the relay and mesh sync run for, or "" while they're off */
    private online = "";

    constructor(private readonly opts: DaemonCloudOptions) {
        this.trustStore = new CloudTrustStore(opts.dir);
        this.fetchImpl = opts.fetchImpl ?? fetch;

        this.relay = new CloudRelayClient({
            trustStore: this.trustStore,
            handlers: createRemoteTunnelHandlers({ panelsDir: opts.panelsDir, openRemoteChannel: opts.openRemoteChannel }),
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
            peerIdentityKey: (id) => opts.peers.cloudIdentityKey(id, computerIdOf),
            fetchImpl: this.fetchImpl,
        });

        // pairing is full trust: paired computers hand each other the whole mesh
        opts.peers.useMesh({
            handover: () => this.trustStore.handover(),
            take: (handed, how) => this.trustStore.takeMesh(untrusted(handed), how),
            rotate: () => this.trustStore.rotateMesh(),
            reset: () => this.trustStore.resetMesh(),
        });
    }

    private readonly followComputers = () => void this.meshLink.check();

    start(): void {
        if (this.started) return;
        this.started = true;
        this.stopListening = this.trustStore.onChange(() => this.follow());
        this.opts.peers.on("change", this.followComputers);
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
            os: process.platform,
            arch: process.arch,
            daemonVersion: PAPERCRANE_VERSION,
        };
    }

    stop(): void {
        this.started = false;
        this.stopListening?.();
        this.stopListening = null;
        this.opts.peers.off("change", this.followComputers);
        this.goOffline();
    }

    /** After any trust change: tell paired computers, list the mesh, and run Cloud for the link as it stands. */
    private follow(): void {
        if (!this.started) return;
        const handed = JSON.stringify(this.trustStore.handover());
        if (handed !== this.handedOver) {
            this.handedOver = handed;
            this.opts.peers.meshChanged();
        }
        void this.meshLink.check();
        const view = this.trustStore.isLinked() && !this.trustStore.needsEndorsement() ? this.trustStore.meshView() : null;
        const want = view ? `${view.meshId}\n${view.epoch}` : "";
        if (want === this.online) return;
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

    async status() {
        await this.trustStore.ready();
        const identity = await this.trustStore.getIdentityKeyPair();
        const view = this.trustStore.meshView();
        const link = await this.trustStore.link();
        const computerId = this.trustStore.computerId();
        return {
            linked: link !== null,
            connected: this.relay.isConnected(),
            computerId,
            identityPublicKey: identity.publicKeyBase64Url,
            meshId: view.meshId,
            meshPublicKey: view.meshPublicKey,
            epoch: view.epoch,
            linkId: await this.trustStore.linkIdFor(computerId),
            link: link && { cloudOrigin: link.target.cloudOrigin, appOrigin: link.target.appOrigin, accountId: link.target.accountId },
            controllers: (link?.controllers ?? []).map((c) => ({ credentialId: c.credentialId })),
            needsEndorsement: this.trustStore.needsEndorsement(),
            // the mesh key wasn't rotated after a computer was taken out; it stands until a rotation goes through
            rotationProblem: this.opts.peers.rotationProblem(),
            grants: this.trustStore.grants(),
        };
    }

    /**
     * Checks the link answer Cloud relayed against the secret this computer
     * made at start, and links the whole mesh. The desktop then has Cloud list
     * this computer under the owner's account with what this returns.
     */
    private async finishLink(body: { answer: Untrusted; accountId: string }) {
        const approval = await this.trustStore.finishLink(body.answer, body.accountId);
        const view = this.trustStore.meshView();
        return {
            meshId: view.meshId,
            epoch: view.epoch,
            listing: await this.meshLink.ownListing(),
            endorsement: Verified.expect(approval, "link_approval").endorsement,
        };
    }

    /**
     * Unlinks every paired computer at once. The unlink stands whatever Cloud
     * says; the unlinked record is left with Cloud for computers that only meet
     * there, then Cloud is asked to forget the mesh. Cloud's answers are only reported.
     */
    private async unlink(): Promise<{ ok: true; cloud: { ok: true } | { ok: false; error: string } }> {
        const before = await this.trustStore.link();
        await this.trustStore.unlink();
        if (!before) return { ok: true, cloud: { ok: true } };
        const failed: string[] = [];
        const report = (err: unknown) => failed.push(err instanceof Error ? err.message : String(err));
        await this.meshSync.pushNow(before.target.cloudOrigin).catch(report);
        try {
            const res = await this.fetchImpl(`${before.target.cloudOrigin}/v1/meshes/${encodeURIComponent(before.meshId)}`, {
                method: "DELETE",
                redirect: "error",
                headers: { Authorization: `Bearer ${this.trustStore.daemonToken()}` },
                signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS),
            });
            if (!res.ok) throw await cloudRefusal(res);
            await res.body?.cancel();
        } catch (err) {
            report(err);
        }
        return { ok: true, cloud: failed.length === 0 ? { ok: true } : { ok: false, error: failed.join(" ") } };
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
                    sendJson(200, { ok: true, epoch: await this.trustStore.removePasskey(decode(removeBody, body).credentialId) });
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
