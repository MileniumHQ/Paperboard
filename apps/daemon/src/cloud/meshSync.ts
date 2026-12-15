// Mesh facts through Cloud, for computers of a mesh that can't reach each other.
//
// Each computer seals what its list says (SharedLine[]) with the mesh's
// secret, signs the envelope with its identity key and leaves it with Cloud:
//   PUT /v1/mesh/:meshId/facts
//   GET /v1/mesh/:meshId/facts?since=0
// Cloud keeps only ciphertext; it can't read, forge or change one. An envelope
// opens only with a listed peer's identity key, and a peer's version must rise
// past the highest this computer ever took from it, kept on disk, so Cloud
// can't replay an old one, not even after a restart. This computer numbers its
// own past every number it used, whatever Cloud says it holds.

import * as path from "path";
import {
    decryptMeshFactEnvelope,
    encryptMeshFactEnvelope,
    type CloudMeshFactEnvelope,
} from "@mileniumhq/paperapi/cloud";
import { b64, decode, ed25519Signature, id, int, list, object, readJsonResponse } from "@mileniumhq/paperapi/cloud/trust";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { base64UrlDecode } from "@mileniumhq/paperapi/cloud";
import { logger } from "../core/logger";
import { isRecord, readStateFileSync, unrefTimer, writeJsonAtomicSync } from "../core/storage";
import { ensurePrivateDir } from "../core/paths";
import { type CloudFetch, cloudRefusal } from "./meshLink";
import type { CloudTrustStore } from "./trustStore";

export const MESH_FACTS_FILE = "mesh_facts.json";
const DEFAULT_SYNC_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const CIPHERTEXT_MAX_BYTES = 384 * 1024;
const ENVELOPES_MAX = 256;
const ANSWER_MAX_BYTES = 32 * 1024 * 1024;

export interface MeshFactsPayload {
    version: 1;
    lines: SharedLine[];
}

const envelopeCodec = object({
    meshId: id,
    computerId: id,
    version: int(1),
    updatedAt: int(0),
    iv: b64(12),
    ciphertext: b64([16, CIPHERTEXT_MAX_BYTES]),
    signature: ed25519Signature,
});
const pullAnswer = object({ envelopes: list(envelopeCodec, ENVELOPES_MAX) });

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

    /** seals and signs what this computer's list says */
    async createEnvelope(): Promise<CloudMeshFactEnvelope> {
        const link = await this.opts.trustStore.link();
        if (!link) throw new Error("This computer isn't linked to Paperboard Cloud");
        const identity = await this.opts.trustStore.getIdentityKeyPair();
        const payload: MeshFactsPayload = { version: 1, lines: this.opts.getLocalFacts() };
        return encryptMeshFactEnvelope({
            meshId: link.meshId,
            computerId: link.computerId,
            version: this.nextVersion(),
            meshSecret: this.opts.trustStore.meshSecretBytes(),
            daemonEd25519PrivateKey: identity.privateKey,
            facts: payload,
        });
    }

    async pushNow(): Promise<void> {
        const link = await this.opts.trustStore.link();
        if (!link) throw new Error("This computer isn't linked to Paperboard Cloud");
        const envelope = await this.createEnvelope();
        const res = await this.fetchImpl(`${link.target.cloudOrigin}/v1/mesh/${encodeURIComponent(link.meshId)}/facts`, {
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
                if (envelope.meshId !== link.meshId) throw new Error("an envelope of another mesh");
                const key = await this.opts.peerIdentityKey(envelope.computerId);
                if (!key) throw new Error("not a computer of this mesh");
                const payload = await decryptMeshFactEnvelope<unknown>({
                    envelope,
                    meshSecret: this.opts.trustStore.meshSecretBytes(),
                    daemonEd25519PublicKeyRaw: base64UrlDecode(key),
                });
                if (!isPayload(payload)) throw new Error("not mesh facts");
                // the mesh changed while this one was opened: the next pull reads the new one
                if (generation !== this.generation || this.opts.trustStore.meshView().meshId !== link.meshId) break;
                this.save({ ...this.versions, peers: { ...this.versions.peers, [envelope.computerId]: envelope.version } });
                if (this.opts.mergePeerFacts(payload.lines)) result.changed = true;
                result.applied++;
            } catch (err) {
                result.rejected++;
                // quiet: Cloud handed something that doesn't open; it is left out, and the rest still counts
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

function isPayload(value: unknown): value is MeshFactsPayload {
    return isRecord(value) && value.version === 1 && Array.isArray(value.lines);
}
