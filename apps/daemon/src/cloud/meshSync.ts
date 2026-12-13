// Whole-Mesh Linking & Encrypted Offline Mesh Fact Sync.
//
// Each daemon encrypts its local mesh facts (SharedLine[] from Peers/SharedList)
// with AES-256-GCM (derived from the mesh's shared secret) and signs the envelope
// with its Ed25519 identity key before uploading to Paperboard Cloud's AccountHub DO:
//   PUT /v1/mesh/:meshId/facts
//   GET /v1/mesh/:meshId/facts?since=<version>
//
// Cloud stores ONLY opaque ciphertext envelopes and cannot read or forge mesh facts.
// On pull, every peer envelope's Ed25519 signature is verified against that peer's
// known identity public key and decrypted before merging into local mesh state.

import {
    base64UrlDecode,
    decryptMeshFactEnvelope,
    encryptMeshFactEnvelope,
    type CloudMeshFactEnvelope,
} from "@mileniumhq/paperapi/cloud";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { logger } from "../core/logger";
import { unrefTimer } from "../core/storage";
import type { CloudTrustStore } from "./trustStore";

export interface MeshFactsPayload {
    version: 1;
    lines: SharedLine[];
}

export interface PeerIdentityLookup {
    /**
     * Resolves a peer computer's Ed25519 public key (base64url raw 32 bytes).
     * Returns null/undefined if the peer is unknown/untrusted.
     */
    getPeerIdentityPublicKey(computerId: string): string | null | undefined | Promise<string | null | undefined>;
}

export interface CloudMeshSyncOptions {
    trustStore: CloudTrustStore;
    /** Returns the local daemon's current mesh facts to encrypt and upload. */
    getLocalFacts: () => SharedLine[];
    /** Merges verified & decrypted peer mesh facts into local state. Returns true if anything changed. */
    mergePeerFacts: (lines: readonly SharedLine[], fromComputerId: string) => boolean;
    /** Lookup for trusted peer Ed25519 identity public keys. */
    peerKeys: PeerIdentityLookup;
    /** Optional fetch override for deterministic tests. */
    fetchImpl?: typeof fetch;
    /** Periodic sync interval in ms (default 60s). */
    intervalMs?: number;
}

export interface MeshPullResult {
    appliedEnvelopes: number;
    rejectedEnvelopes: number;
    changed: boolean;
    highestVersion: number;
}

const DEFAULT_SYNC_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

function isMeshFactsPayload(v: unknown): v is MeshFactsPayload {
    return (
        typeof v === "object" &&
        v !== null &&
        (v as Record<string, unknown>).version === 1 &&
        Array.isArray((v as Record<string, unknown>).lines)
    );
}

export class CloudMeshSync {
    private readonly peerVersions = new Map<string, number>();
    private timer: ReturnType<typeof setInterval> | null = null;
    private running = false;
    private generation = 0;
    private readonly fetchImpl: typeof fetch;
    private readonly intervalMs: number;

    constructor(private readonly opts: CloudMeshSyncOptions) {
        this.fetchImpl = opts.fetchImpl ?? fetch;
        this.intervalMs = opts.intervalMs ?? DEFAULT_SYNC_INTERVAL_MS;
    }

    start(): void {
        if (this.running) return;
        this.running = true;
        if (this.opts.trustStore.isLinked()) {
            void this.syncOnce().catch((err) => {
                logger.warn("[CloudMeshSync] initial sync failed:", err instanceof Error ? err.message : String(err));
            });
        }
        this.timer = setInterval(() => {
            if (!this.opts.trustStore.isLinked()) return;
            void this.syncOnce().catch((err) => {
                logger.warn("[CloudMeshSync] periodic sync failed:", err instanceof Error ? err.message : String(err));
            });
        }, this.intervalMs);
        unrefTimer(this.timer);
    }

    stop(): void {
        this.running = false;
        this.generation++;
        this.peerVersions.clear();
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /** Encrypts and signs local mesh facts into a CloudMeshFactEnvelope. */
    async createEnvelope(now?: number): Promise<CloudMeshFactEnvelope> {
        const link = this.opts.trustStore.getLink();
        if (!link) {
            throw new Error("Computer is not linked to Paperboard Cloud");
        }
        const identity = await this.opts.trustStore.getIdentityKeyPair();
        const meshSecret = this.opts.trustStore.getMeshSecretBytes();
        const version = this.opts.trustStore.nextMeshVersion();
        const payload: MeshFactsPayload = {
            version: 1,
            lines: this.opts.getLocalFacts(),
        };
        return encryptMeshFactEnvelope({
            meshId: link.meshId,
            computerId: link.computerId,
            version,
            meshSecret,
            daemonEd25519PrivateKey: identity.privateKey,
            facts: payload,
            now,
        });
    }

    /** Verifies and decrypts a single peer envelope; throws if untrusted or tampered. */
    async openPeerEnvelope(envelope: CloudMeshFactEnvelope): Promise<MeshFactsPayload> {
        const link = this.opts.trustStore.getLink();
        if (!link) {
            throw new Error("Computer is not linked to Paperboard Cloud");
        }
        if (envelope.meshId !== link.meshId) {
            throw new Error(`Mesh ID mismatch: expected ${link.meshId}, got ${envelope.meshId}`);
        }
        const peerPubKeyB64 = await this.opts.peerKeys.getPeerIdentityPublicKey(envelope.computerId);
        if (!peerPubKeyB64) {
            throw new Error(`Unknown peer identity key for computer ${envelope.computerId}`);
        }
        const meshSecret = this.opts.trustStore.getMeshSecretBytes();
        const decrypted = await decryptMeshFactEnvelope<unknown>({
            envelope,
            meshSecret,
            daemonEd25519PublicKeyRaw: base64UrlDecode(peerPubKeyB64),
        });
        if (!isMeshFactsPayload(decrypted)) {
            throw new Error("Decrypted mesh fact envelope has invalid payload shape");
        }
        return decrypted;
    }

    /** Encrypts and pushes local mesh facts to PUT /v1/mesh/:meshId/facts. */
    async pushNow(): Promise<CloudMeshFactEnvelope> {
        const link = this.opts.trustStore.getLink();
        if (!link) {
            throw new Error("Computer is not linked to Paperboard Cloud");
        }
        const generation = this.generation;
        const envelope = await this.createEnvelope();
        if (generation !== this.generation || link.meshSecret !== this.opts.trustStore.getLink()?.meshSecret) {
            throw new Error("Mesh changed during push");
        }
        const url = `${link.cloudOrigin}/v1/mesh/${encodeURIComponent(link.meshId)}/facts`;
        const res = await this.fetchImpl(url, {
            method: "PUT",
            headers: {
                Authorization: `Bearer ${link.daemonToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(envelope),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) {
            // quiet: the body is best-effort context for the error thrown below
            const text = await res.text().catch(() => "");
            throw new Error(`Mesh facts push failed (${res.status}): ${text || res.statusText}`);
        }
        return envelope;
    }

    /** Pulls peer envelopes from GET /v1/mesh/:meshId/facts, verifies, decrypts, and merges them. */
    async pullNow(): Promise<MeshPullResult> {
        const link = this.opts.trustStore.getLink();
        if (!link) {
            throw new Error("Computer is not linked to Paperboard Cloud");
        }
        const generation = this.generation;
        const url = `${link.cloudOrigin}/v1/mesh/${encodeURIComponent(link.meshId)}/facts?since=0`;
        const res = await this.fetchImpl(url, {
            method: "GET",
            headers: {
                Authorization: `Bearer ${link.daemonToken}`,
            },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) {
            // quiet: the body is best-effort context for the error thrown below
            const text = await res.text().catch(() => "");
            throw new Error(`Mesh facts pull failed (${res.status}): ${text || res.statusText}`);
        }
        const body = (await res.json()) as { envelopes?: CloudMeshFactEnvelope[] };
        if (generation !== this.generation) throw new Error("Mesh changed during pull");
        const envelopes = Array.isArray(body.envelopes) ? body.envelopes : [];

        let appliedEnvelopes = 0;
        let rejectedEnvelopes = 0;
        let changed = false;
        let highestVersion = 0;

        for (const envelope of envelopes) {
            if (envelope.computerId === link.computerId) {
                this.opts.trustStore.raiseMeshVersion(envelope.version);
                continue;
            }
            const seenForPeer = this.peerVersions.get(envelope.computerId) ?? 0;
            if (envelope.version <= seenForPeer) {
                if (seenForPeer > highestVersion) highestVersion = seenForPeer;
                continue;
            }
            try {
                const payload = await this.openPeerEnvelope(envelope);
                if (generation !== this.generation || link.meshSecret !== this.opts.trustStore.getLink()?.meshSecret) {
                    throw new Error("Mesh changed during pull");
                }
                const merged = this.opts.mergePeerFacts(payload.lines, envelope.computerId);
                if (merged) changed = true;
                appliedEnvelopes++;
                this.peerVersions.set(envelope.computerId, envelope.version);
                if (envelope.version > highestVersion) highestVersion = envelope.version;
            } catch (err) {
                rejectedEnvelopes++;
                logger.warn(
                    `[CloudMeshSync] rejected peer envelope from ${envelope.computerId}:`,
                    err instanceof Error ? err.message : String(err),
                );
            }
        }

        return { appliedEnvelopes, rejectedEnvelopes, changed, highestVersion };
    }

    async syncOnce(): Promise<MeshPullResult> {
        const generation = this.generation;
        await this.pushNow();
        if (generation !== this.generation) throw new Error("Mesh changed during sync");
        return this.pullNow();
    }
}
