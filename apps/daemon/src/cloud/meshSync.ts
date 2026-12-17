// Paired-list facts through Cloud, for paired computers that can't reach each other.
//
// Each computer signs what its list says (SharedLine[]) with its own identity
// key and seals it to each computer it lists, to that computer's own seal
// key, then leaves it with Cloud:
//   PUT /v1/mesh/:meshId/facts
//   GET /v1/mesh/:meshId/facts?since=0
// The mesh id only groups them there. Cloud keeps only ciphertext; it can't
// read, forge or change one. An envelope opens only from a computer this one
// lists, and its version must rise past the highest this computer ever took
// from that computer, kept on disk, so Cloud can't replay an old one, not even
// after a restart. This computer numbers its own past every number it used,
// whatever Cloud says it holds.
//
// The link, its passkeys and revoked MCP grants are lines of the list
// (peers/linkLines.ts), so an unlink, a removed passkey or a revoked grant
// reaches computers that only meet through Cloud this way too.
//
// The versions file is what keeps Cloud from replaying an old envelope: a
// missing one starts fresh, but one that's there and won't read keeps Cloud
// off (trust_unreadable) and is never written over.

import * as fs from "fs";
import * as path from "path";
import {
    bool,
    CloudContractError,
    type Codec,
    computerIdOf,
    decode,
    type FactsEnvelope,
    factsEnvelope,
    id,
    int,
    list,
    object,
    openFacts,
    optional,
    origin,
    parseJson,
    readJsonResponse,
    sealFacts,
    text,
    untrusted,
    Verified,
} from "@mileniumhq/paperapi/cloud/trust";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { logger } from "../core/logger";
import { unrefTimer, writeJsonAtomicSync } from "../core/storage";
import { ensurePrivateDir } from "../core/paths";
import { type CloudFetch, cloudRefusal, type MeshComputer } from "./meshLink";
import { type CloudTrustStore, TrustRefusal } from "./trustStore";

export const MESH_FACTS_FILE = "mesh_facts.json";
const DEFAULT_SYNC_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const ENVELOPES_MAX = 256;
const ANSWER_MAX_BYTES = 32 * 1024 * 1024;
const STATE_MAX_BYTES = 1024 * 1024;
const LISTED_MAX = 16;

// each envelope is the door's to open; its sender and version are read first only to pass over its own and ones already taken
const pullAnswer = object({ envelopes: list((value, path) => ({ raw: untrusted(value), head: factsEnvelope(value, path) }), ENVELOPES_MAX) });

// a line's shape; whether it can stand is the shared list's to judge (SharedList.allows)
const lineFields = object({ key: text(256), value: (value) => value, by: text(128, 0), count: int(1), life: int(1), gone: optional(bool) });
const sharedLine: Codec<SharedLine> = (value, path) => {
    const { gone, ...line } = lineFields(value, path);
    return gone ? { ...line, gone: true } : line;
};
const payloadCodec = object({ lines: list(sharedLine, 2000) });

/** a Cloud this computer is listed with, and the mesh id it was listed under there */
export interface Listing {
    cloudOrigin: string;
    meshId: string;
}

interface Versions {
    /** the highest version this computer numbered its own facts with */
    own: number;
    /** the highest version taken from each computer, by Cloud computer id */
    peers: Record<string, number>;
    /** the Clouds this computer is listed with: the one it's linked to, and any it still has to leave */
    listed: Listing[];
}

const version: Codec<number> = int(0);
const peerVersions: Codec<Record<string, number>> = (value, path) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new CloudContractError("malformed", path, "not an object");
    return Object.fromEntries(Object.entries(value).map(([computerId, v]) => [id(computerId, `${path}.key`), version(v, `${path}.${computerId}`)]));
};
const versionsCodec: Codec<Versions> = object({
    own: version,
    peers: peerVersions,
    listed: list(object({ cloudOrigin: origin, meshId: id }), LISTED_MAX),
});

/** the versions file as kept; a missing one is fresh, and one that won't read throws */
function readVersions(file: string): Versions {
    let raw: string;
    try {
        raw = fs.readFileSync(file, "utf8");
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return { own: 0, peers: {}, listed: [] };
        throw err;
    }
    return decode(versionsCodec, parseJson(raw, STATE_MAX_BYTES), "versions");
}

export interface CloudMeshSyncOptions {
    dir: string;
    trustStore: CloudTrustStore;
    /** what this computer's list says, to seal and leave with Cloud */
    getLocalFacts: () => Promise<SharedLine[]>;
    /** takes what another computer's list said; whether anything changed */
    mergePeerFacts: (lines: readonly SharedLine[]) => Promise<boolean>;
    /** every computer the paired list has had: the others it lists now are whom facts are sealed to */
    computers: () => MeshComputer[];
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
    /** why the versions file can't be used: Cloud stays off until someone fixes or removes it */
    readonly unreadable: TrustRefusal | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    private running = false;
    private syncing = false;
    private again = false;
    private generation = 0;
    private readonly fetchImpl: CloudFetch;

    constructor(private readonly opts: CloudMeshSyncOptions) {
        ensurePrivateDir(opts.dir);
        this.file = path.join(opts.dir, MESH_FACTS_FILE);
        try {
            this.versions = readVersions(this.file);
        } catch (err) {
            this.versions = { own: 0, peers: {}, listed: [] };
            this.unreadable = new TrustRefusal(
                "trust_unreadable",
                `${this.file} can't be read (${err instanceof Error ? err.message : String(err)})`,
            );
        }
        this.fetchImpl = opts.fetchImpl ?? fetch;
    }

    start(): void {
        if (this.running || this.unreadable) return;
        this.running = true;
        this.syncSoon();
        this.timer = setInterval(() => this.syncSoon(), this.opts.intervalMs ?? DEFAULT_SYNC_INTERVAL_MS);
        unrefTimer(this.timer);
    }

    /** Leaves this computer's facts and takes the others' now, once more after one already going: after a change, and on each tick. */
    syncSoon(): void {
        if (!this.running) return;
        if (this.syncing) {
            this.again = true;
            return;
        }
        this.syncing = true;
        void (async () => {
            do {
                this.again = false;
                if (!this.opts.trustStore.isLinked()) break;
                try {
                    await this.syncOnce();
                } catch (err) {
                    // quiet: the paired computers still keep each other up directly; this tries again next tick
                    logger.warn("[CloudMeshSync] facts didn't go through Cloud:", err instanceof Error ? err.message : String(err));
                }
            } while (this.again && this.running);
            this.syncing = false;
        })();
    }

    stop(): void {
        this.running = false;
        this.generation++;
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }

    private save(next: Versions): void {
        if (this.unreadable) throw this.unreadable;
        writeJsonAtomicSync(this.file, next, { mode: 0o600 });
        this.versions = next;
    }

    /** the Clouds this computer is listed with, oldest first */
    listings(): Listing[] {
        return this.versions.listed.map((l) => ({ ...l }));
    }

    /** remembers that this computer is listed with a Cloud, in this mesh; kept across restarts so it's left after an unlink */
    listedWith(listing: Listing): void {
        const now = this.versions.listed.find((l) => l.cloudOrigin === listing.cloudOrigin);
        if (now?.meshId === listing.meshId) return;
        const listed = [...this.versions.listed.filter((l) => l.cloudOrigin !== listing.cloudOrigin), { ...listing }].slice(-LISTED_MAX);
        this.save({ ...this.versions, listed });
    }

    /** forgets a Cloud once this computer's listing is off it */
    left(cloudOrigin: string): void {
        if (!this.versions.listed.some((l) => l.cloudOrigin === cloudOrigin)) return;
        this.save({ ...this.versions, listed: this.versions.listed.filter((l) => l.cloudOrigin !== cloudOrigin) });
    }

    /** the next version of this computer's own facts: past every one it used, even if the clock went back */
    private nextVersion(): number {
        const version = Math.max(this.versions.own + 1, Date.now());
        this.save({ ...this.versions, own: version });
        return version;
    }

    /** signs what this computer's list says and seals it to each computer it lists; linked or not */
    async createEnvelope(): Promise<FactsEnvelope> {
        await this.opts.trustStore.ready();
        const identity = await this.opts.trustStore.getIdentityKeyPair();
        return sealFacts({
            computerId: this.opts.trustStore.computerId(),
            version: this.nextVersion(),
            now: Date.now(),
            identityKey: identity.privateKey,
            to: await this.recipients(),
            facts: { lines: await this.opts.getLocalFacts() },
        });
    }

    /** the other computers the list has, each with its seal key */
    private async recipients(): Promise<{ computerId: string; sealKey: string }[]> {
        const own = this.opts.trustStore.computerId();
        const to: { computerId: string; sealKey: string }[] = [];
        for (const computer of this.opts.computers()) {
            if (computer.gone || !computer.cloud) continue;
            const computerId = await computerIdOf(computer.cloud.identityPublicKey);
            if (computerId !== own && !to.some((t) => t.computerId === computerId)) to.push({ computerId, sealKey: computer.cloud.sealPublicKey });
        }
        return to;
    }

    /**
     * Leaves this computer's envelope with Cloud. `listing` sends it to a Cloud
     * after an unlink too, so the other computers learn of it.
     */
    async pushNow(listing?: Listing): Promise<void> {
        const to = listing ?? (await this.linkedListing());
        const envelope = await this.createEnvelope();
        const res = await this.fetchImpl(`${to.cloudOrigin}/v1/mesh/${encodeURIComponent(to.meshId)}/facts`, {
            method: "PUT",
            redirect: "error",
            headers: { Authorization: `Bearer ${this.opts.trustStore.daemonToken()}`, "Content-Type": "application/json" },
            body: JSON.stringify(envelope),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) throw await cloudRefusal(res);
        await res.body?.cancel();
    }

    private async linkedListing(): Promise<Listing> {
        const link = await this.opts.trustStore.link();
        if (!link) throw new Error("This computer isn't linked to Paperboard Cloud");
        return { cloudOrigin: link.target.cloudOrigin, meshId: link.meshId };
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
        for (const { raw, head } of envelopes) {
            if (head.computerId === link.computerId || head.version <= (this.versions.peers[head.computerId] ?? 0)) continue;
            try {
                const said = await openFacts({
                    envelope: raw,
                    signerKey: (computerId) => this.opts.trustStore.identityKeyOf(computerId),
                    computerId: link.computerId,
                    sealKey: this.opts.trustStore.sealKey(),
                });
                const facts = Verified.expect(said, "facts");
                const payload = decode(payloadCodec, facts.facts, "facts");
                // stopped while this one was opened: the next sync reads it
                if (generation !== this.generation) break;
                this.save({ ...this.versions, peers: { ...this.versions.peers, [facts.computerId]: facts.version } });
                if (await this.opts.mergePeerFacts(payload.lines)) result.changed = true;
                result.applied++;
            } catch (err) {
                result.rejected++;
                // quiet: Cloud handed something that doesn't open from a computer this one lists; it is left out, and the rest still counts
                logger.warn("[CloudMeshSync] left out an envelope:", err instanceof Error ? err.message : String(err));
            }
        }
        return result;
    }

    async syncOnce(): Promise<MeshPullResult> {
        await this.pushNow();
        return this.pullNow();
    }
}
