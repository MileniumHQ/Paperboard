// Mesh facts through Cloud, for computers of a mesh that can't reach each other.
//
// Each computer seals what its list says (SharedLine[]), its signed link record
// and its revoked MCP grants with the mesh's secret, signs the envelope with
// its identity key and leaves it with Cloud:
//   PUT /v1/mesh/:meshId/facts
//   GET /v1/mesh/:meshId/facts?since=0
// Cloud keeps only ciphertext; it can't read, forge or change one. An envelope
// opens only with a listed peer's identity key, and a peer's version must rise
// past the highest this computer ever took from it, kept on disk, so Cloud
// can't replay an old one, not even after a restart. This computer numbers its
// own past every number it used, whatever Cloud says it holds.
//
// A peer's record and revocations are taken the way a paired computer's are
// (peer:sync, the trust store's takeMesh), so an unlink, a removed passkey or a
// revoked grant reaches computers that only meet through Cloud.

import * as path from "path";
import type { CloudMeshFactEnvelope } from "@mileniumhq/paperapi/cloud";
import { bool, type Codec, decode, int, list, meshFactEnvelope, object, openMeshFacts, optional, readJsonResponse, sealMeshFacts, text, untrusted } from "@mileniumhq/paperapi/cloud/trust";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { logger } from "../core/logger";
import { isRecord, readStateFileSync, unrefTimer, writeJsonAtomicSync } from "../core/storage";
import { ensurePrivateDir } from "../core/paths";
import { type CloudFetch, cloudRefusal } from "./meshLink";
import type { CloudTrustStore } from "./trustStore";

export const MESH_FACTS_FILE = "mesh_facts.json";
const DEFAULT_SYNC_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const ENVELOPES_MAX = 256;
const ANSWER_MAX_BYTES = 32 * 1024 * 1024;

export interface MeshFactsPayload {
    lines: SharedLine[];
    /** the mesh's signed link record as this computer holds it */
    record: unknown;
    revokedGrants: unknown;
}

const pullAnswer = object({ envelopes: list(meshFactEnvelope, ENVELOPES_MAX) });

// a line's shape; whether it can stand is the shared list's to judge (SharedList.allows)
const lineFields = object({ key: text(256), value: (value) => value, by: text(128, 0), count: int(1), life: int(1), gone: optional(bool) });
const sharedLine: Codec<SharedLine> = (value, path) => {
    const { gone, ...line } = lineFields(value, path);
    return gone ? { ...line, gone: true } : line;
};
const payloadCodec: Codec<MeshFactsPayload> = object({
    lines: list(sharedLine, 2000),
    // checked by the trust store, the way a paired computer's handover is
    record: (value) => value,
    revokedGrants: (value) => value,
});

interface Versions {
    /** the highest version this computer numbered its own facts with */
    own: number;
    /** the highest version taken from each peer, by Cloud computer id */
    peers: Record<string, number>;
}

function isVersions(value: unknown): value is Versions {
    return isRecord(value) && Number.isSafeInteger(value.own) && isRecord(value.peers)
        && Object.values(value.peers).every((v) => Number.isSafeInteger(v));
}

export interface CloudMeshSyncOptions {
    dir: string;
    trustStore: CloudTrustStore;
    /** what this computer's list says, to seal and leave with Cloud */
    getLocalFacts: () => SharedLine[];
    /** takes what a peer's list said; whether anything changed */
    mergePeerFacts: (lines: readonly SharedLine[]) => boolean;
    /** a listed peer's identity key by its Cloud computer id, or null */
    peerIdentityKey: (computerId: string) => Promise<string | null>;
    fetchImpl?: CloudFetch;
    intervalMs?: number;
}

export interface MeshPullResult {
    applied: number;
    rejected: number;
    changed: boolean;
}

export class CloudMeshSync {
    private readonly file: string;
    private versions: Versions;
    private timer: ReturnType<typeof setInterval> | null = null;
    private running = false;
    private generation = 0;
    private readonly fetchImpl: CloudFetch;

    constructor(private readonly opts: CloudMeshSyncOptions) {
        ensurePrivateDir(opts.dir);
        this.file = path.join(opts.dir, MESH_FACTS_FILE);
        this.versions = readStateFileSync<Versions>(this.file, { own: 0, peers: {} }, "mesh facts", isVersions);
        this.fetchImpl = opts.fetchImpl ?? fetch;
    }

    start(): void {
        if (this.running) return;
        this.running = true;
        const tick = () => {
            if (!this.opts.trustStore.isLinked() || this.opts.trustStore.needsEndorsement()) return;
            this.syncOnce().catch((err) => {
                // quiet: the paired computers still keep each other up directly; this tries again next tick
                logger.warn("[CloudMeshSync] mesh facts didn't go through Cloud:", err instanceof Error ? err.message : String(err));
            });
        };
        tick();
        this.timer = setInterval(tick, this.opts.intervalMs ?? DEFAULT_SYNC_INTERVAL_MS);
        unrefTimer(this.timer);
    }

    stop(): void {
        this.running = false;
        this.generation++;
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }

    private save(next: Versions): void {
        writeJsonAtomicSync(this.file, next, { mode: 0o600 });
        this.versions = next;
    }

    /** the next version of this computer's own facts: past every one it used, even if the clock went back */
    private nextVersion(): number {
        const version = Math.max(this.versions.own + 1, Date.now());
        this.save({ ...this.versions, own: version });
        return version;
    }

    /** seals and signs what this computer's list says, with its link record and revocations; linked or not */
    async createEnvelope(): Promise<CloudMeshFactEnvelope> {
        await this.opts.trustStore.ready();
        const identity = await this.opts.trustStore.getIdentityKeyPair();
        // everything below is read at once, so the record, id and secret are of one mesh
        const own = this.opts.trustStore.handover();
        if (!own) throw new Error("This computer's Cloud trust isn't loaded");
        const payload: MeshFactsPayload = { lines: this.opts.getLocalFacts(), record: own.record, revokedGrants: own.revokedGrants };
        return sealMeshFacts({
            meshId: this.opts.trustStore.meshView().meshId,
            computerId: this.opts.trustStore.computerId(),
            version: this.nextVersion(),
            now: Date.now(),
            meshSecret: this.opts.trustStore.meshSecretBytes(),
            identityKey: identity.privateKey,
            facts: payload,
        });
    }

    /**
     * Leaves this computer's envelope with Cloud. `cloudOrigin` sends it after
     * an unlink too, so the other computers learn of it.
     */
    async pushNow(cloudOrigin?: string): Promise<void> {
        const origin = cloudOrigin ?? (await this.opts.trustStore.link())?.target.cloudOrigin;
        if (!origin) throw new Error("This computer isn't linked to Paperboard Cloud");
        const envelope = await this.createEnvelope();
        const res = await this.fetchImpl(`${origin}/v1/mesh/${encodeURIComponent(envelope.meshId)}/facts`, {
            method: "PUT",
            redirect: "error",
            headers: { Authorization: `Bearer ${this.opts.trustStore.daemonToken()}`, "Content-Type": "application/json" },
            body: JSON.stringify(envelope),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) throw await cloudRefusal(res);
        await res.body?.cancel();
    }

    /** takes every peer envelope that opens and is newer than the last one taken from that peer */
    async pullNow(): Promise<MeshPullResult> {
        const link = await this.opts.trustStore.link();
        if (!link) throw new Error("This computer isn't linked to Paperboard Cloud");
        const generation = this.generation;
        const res = await this.fetchImpl(`${link.target.cloudOrigin}/v1/mesh/${encodeURIComponent(link.meshId)}/facts?since=0`, {
            method: "GET",
            redirect: "error",
            headers: { Authorization: `Bearer ${this.opts.trustStore.daemonToken()}` },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) throw await cloudRefusal(res);
        const { envelopes } = decode(pullAnswer, await readJsonResponse(res, ANSWER_MAX_BYTES), "facts");

        const result: MeshPullResult = { applied: 0, rejected: 0, changed: false };
        for (const envelope of envelopes) {
            if (envelope.computerId === link.computerId) continue;
            if (envelope.version <= (this.versions.peers[envelope.computerId] ?? 0)) continue;
            try {
                const signerKey = await this.opts.peerIdentityKey(envelope.computerId);
                if (!signerKey) throw new Error("not a computer of this mesh");
                const opened = await openMeshFacts({ envelope, meshId: link.meshId, meshSecret: this.opts.trustStore.meshSecretBytes(), signerKey });
                const payload = decode(payloadCodec, opened, "facts");
                // the mesh changed while this one was opened: the next pull reads the new one
                if (generation !== this.generation || this.opts.trustStore.meshView().meshId !== link.meshId) break;
                const own = this.opts.trustStore.handover();
                if (!own) throw new Error("This computer's Cloud trust isn't loaded");
                // the peer's record for this same mesh, taken as peer:sync takes one: verified, then settled
                const meshChanged = await this.opts.trustStore.takeMesh(untrusted({ ...own, record: payload.record, revokedGrants: payload.revokedGrants }), "sync");
                this.save({ ...this.versions, peers: { ...this.versions.peers, [envelope.computerId]: envelope.version } });
                if (this.opts.mergePeerFacts(payload.lines) || meshChanged) result.changed = true;
                result.applied++;
                // the record moved this computer off the mesh it pulled for (an unlink stops sync)
                if (generation !== this.generation) break;
            } catch (err) {
                result.rejected++;
                // quiet: Cloud handed something that doesn't open or whose record doesn't hold; it is left out, and the rest still counts
                logger.warn(`[CloudMeshSync] left out an envelope from ${envelope.computerId}:`, err instanceof Error ? err.message : String(err));
            }
        }
        return result;
    }

    async syncOnce(): Promise<MeshPullResult> {
        await this.pushNow();
        return this.pullNow();
    }
}
