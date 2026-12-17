// What this computer trusts for Paperboard Cloud, and the one place that changes it.
//
// Cloud is a relay, never a trust root. Every computer holds a mesh: a
// signing key made on a computer and handed only over pairing, whose id is a
// hash of its public key. The mesh's signed link record names the account it
// is linked to and the passkeys (controllers) it trusts; its epoch only rises.
// A passkey becomes a controller only through a link answer the signing door
// checked against this computer's own one-use secret, so a hacked Cloud can't
// put its own key in, and nothing Cloud says (a 401, an unlink, a missing row)
// takes trust away. Paired computers are one mesh: they hand each other the
// mesh whole, and removing a computer rotates the key for those that stay.
//
// The door makes every record (a transition from the one before, or a check
// of one a peer handed over); this store only ever moves to a `Verified` one,
// in #take. Only this file writes CLOUD_TRUST_FILE (scripts/gate/check-trust-door.ts).

import { createHash, randomBytes } from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
    b64,
    b64_32,
    bool,
    canonDigestB64,
    computerIdOf,
    CloudContractError,
    type Controller,
    credentialId as credentialIdCodec,
    decode,
    type Endorsement,
    endorsement as endorsementCodec,
    id,
    int,
    list,
    type LinkTarget,
    MCP_GRANT_MAX_MS,
    type McpGrant,
    mcpGrant,
    MeshKey,
    type MeshState,
    nullable,
    object,
    endorsedBy,
    openMeshRotation,
    PendingLink,
    type RelyingParty,
    type RemovedPasskey,
    removedKey,
    removedPasskey,
    relyingPartyOf,
    MESH_PASSKEYS_MAX,
    MESH_REMOVED_MAX,
    parseJson,
    SealKey,
    type SealedRotation,
    sealedRotation,
    sealMeshRotation,
    settleMesh,
    settleRelayedRecord,
    type SignedLinkRecord,
    signedLinkRecord,
    text,
    untrusted,
    type Untrusted,
    Verified,
    verifyLinkAnswer,
    verifyLinkRecord,
    type VerifiedLinkApproval,
    type VerifiedLinkRecord,
    type VerifiedMcpGrant,
    type VerifiedMeshFacts,
    type VerifiedSession,
    type BrowserPass,
} from "@mileniumhq/paperapi/cloud/trust";
import { base64UrlDecode, base64UrlEncode } from "@mileniumhq/paperapi/cloud";
import { logger } from "../core/logger";
import { writeJsonAtomicSync } from "../core/storage";
import { ensurePrivateDir } from "../core/paths";

export const CLOUD_TRUST_FILE = "cloud_trust.json";
const REVOKED_MAX = 1024;
const GRANTS_MAX = 256;
/** far past what the file holds at its limits; a bigger one isn't this file */
const TRUST_FILE_MAX_BYTES = 16 * 1024 * 1024;

/** Why a trust change was refused; `code` goes to the desktop as is. */
export class TrustRefusal extends Error {
    constructor(
        readonly code: "link_not_started" | "mesh_changed" | "not_linked" | "unknown_passkey" | "last_passkey" | "too_many_passkeys" | "too_many_grants" | "trust_unreadable",
        message: string,
    ) {
        super(message);
        this.name = "TrustRefusal";
    }
}

// ---------------------------------------------------------------------------
// What is kept
// ---------------------------------------------------------------------------

const ED25519_PKCS8_BYTES = 48;
/** an X25519 PKCS#8 key and a 64-byte ML-KEM seed */
const SEAL_KEY_BYTES = 48 + 64;

interface StoredMesh {
    /** the mesh's private key, PKCS#8 */
    key: string;
    /** the 32-byte key mesh facts are sealed with; Cloud never has it */
    secret: string;
    record: SignedLinkRecord;
    /** the touch by which a passkey linked this meshId, once one did: it seals a rotation to the others, and Cloud keeps it for browsers */
    endorsement: Endorsement | null;
    /** this mesh is a rotation this computer made for an unpair: if another rotation wins, it rotates again */
    rotatedHere: boolean;
    /** the passkeys this computer removed itself: the only removals it carries to a mesh that replaces this one (settleMesh) */
    removedHere: RemovedPasskey[];
    /** grants of this mesh revoked on some computer of it; a grant of another mesh never holds here */
    revokedGrants: RevokedGrant[];
    /** a live revocation past REVOKED_MAX was let go: every grant is refused until it would have run out */
    grantsRefusedUntil: number;
}

interface RevokedGrant {
    grantId: string;
    /** no grant made before the revocation outlives this */
    until: number;
}

interface StoredGrant {
    grant: McpGrant;
    credentialId: string;
}

interface TrustState {
    version: 3;
    identityKey: { publicKey: string; privateKeyPkcs8: string } | null;
    /** this computer's seal key (SealKey.export): a rotation of its mesh is sealed to it through Cloud */
    sealKey: string | null;
    /** the one daemon token this computer has; only its hash ever leaves */
    daemonToken: string | null;
    mesh: StoredMesh | null;
    grants: StoredGrant[];
}

const revokedGrant = object({ grantId: id, until: int(0) });
const trustState = object({
    version: int(3, 3),
    identityKey: nullable(object({ publicKey: b64_32, privateKeyPkcs8: b64(ED25519_PKCS8_BYTES) })),
    sealKey: nullable(b64(SEAL_KEY_BYTES)),
    daemonToken: nullable(text(64)),
    mesh: nullable(object({
        key: b64(ED25519_PKCS8_BYTES),
        secret: b64_32,
        record: signedLinkRecord,
        endorsement: nullable(endorsementCodec),
        rotatedHere: bool,
        removedHere: list(removedPasskey, MESH_REMOVED_MAX),
        revokedGrants: list(revokedGrant, REVOKED_MAX),
        grantsRefusedUntil: int(0),
    })),
    grants: list(object({ grant: mcpGrant, credentialId: credentialIdCodec }), GRANTS_MAX),
});

const EMPTY_STATE: TrustState = { version: 3, identityKey: null, sealKey: null, daemonToken: null, mesh: null, grants: [] };

/** What one paired computer hands another: the mesh, key and all. Pairing is full trust. */
export interface MeshHandover {
    key: string;
    secret: string;
    record: SignedLinkRecord;
    /** the passkey touch that linked the handed mesh; checked against its record before it counts */
    endorsement: Endorsement | null;
    /** the passkeys the handing computer removed itself */
    removedHere: RemovedPasskey[];
    /** of the handed mesh; taken only when this computer keeps that mesh */
    revokedGrants: RevokedGrant[];
    /** until when the handing computer refuses every grant of that mesh, for revocations it had to let go; 0 for none */
    grantsRefusedUntil: number;
}
const meshHandover = object({
    key: b64(ED25519_PKCS8_BYTES),
    secret: b64_32,
    // checked against the handed key by the door
    record: (value: unknown) => value,
    endorsement: nullable(endorsementCodec),
    removedHere: list(removedPasskey, MESH_REMOVED_MAX),
    revokedGrants: list(revokedGrant, REVOKED_MAX),
    grantsRefusedUntil: int(0),
});
/** the trust a computer of the mesh tells through Cloud; its lines are the shared list's to read */
const trustFacts = object({
    lines: (value: unknown) => value,
    // checked against this mesh's key by the door
    record: (value: unknown) => value,
    revokedGrants: list(revokedGrant, REVOKED_MAX),
    grantsRefusedUntil: int(0),
});

// ---------------------------------------------------------------------------
// What other parts read
// ---------------------------------------------------------------------------

export interface DaemonIdentityKeyPair {
    publicKeyRaw: Uint8Array<ArrayBuffer>;
    publicKeyBase64Url: string;
    privateKey: CryptoKey;
}

/** the mesh as it stands */
export interface MeshView {
    meshId: string;
    meshPublicKey: string;
    epoch: number;
    /** the mesh-signed record; what the door's session and grant checks take */
    record: VerifiedLinkRecord;
    endorsed: boolean;
}

/** the mesh's link while it is linked */
export interface LinkView extends MeshView {
    target: LinkTarget;
    controllers: Controller[];
    /** where the controllers sign: Cloud's web app */
    rp: RelyingParty;
    /** this computer's Cloud id */
    computerId: string;
    /** this computer's Cloud binding for this record */
    linkId: string;
}

export interface GrantView {
    grantId: string;
    clientName: string;
    computerId: string;
    scopes: string[];
    expiresAt: number;
    credentialId: string;
    /** revoked on some computer of the mesh */
    revoked: boolean;
}

interface Mesh extends MeshState {
    secret: string;
    endorsement: Endorsement | null;
    rotatedHere: boolean;
    removedHere: RemovedPasskey[];
}

/** `removals` and the passkeys `next` removed that `before` hadn't: what a change made here adds */
function removedBy(removals: readonly RemovedPasskey[], before: VerifiedLinkRecord, next: VerifiedLinkRecord): RemovedPasskey[] {
    const had = new Set([...removals, ...Verified.expect(before, "link_record").record.removed].map(removedKey));
    return [...removals, ...Verified.expect(next, "link_record").record.removed.filter((r) => !had.has(removedKey(r)))];
}

export class CloudTrustStore {
    private readonly filePath: string;
    private state: TrustState;
    private mesh: Mesh | null = null;
    private identity: DaemonIdentityKeyPair | null = null;
    private seal: SealKey | null = null;
    private ownComputerId: string | null = null;
    private loading: Promise<void> | null = null;
    /** every mesh change waits its turn, so two never interleave */
    private queue: Promise<unknown> = Promise.resolve();
    private pending: PendingLink | null = null;
    private readonly listeners = new Set<() => void>();

    constructor(dir: string) {
        ensurePrivateDir(dir);
        this.filePath = path.join(dir, CLOUD_TRUST_FILE);
        try {
            this.state = readTrustFile(this.filePath);
        } catch (err) {
            this.state = structuredClone(EMPTY_STATE);
            this.unreadable = this.unreadableFile(err);
        }
    }

    /**
     * Why the trust file can't be used, once it's found unreadable. Only a
     * missing file starts fresh: one that's there but won't read holds this
     * computer's identity and mesh, so Cloud stays off and nothing writes over
     * it until someone fixes or removes it.
     */
    private unreadable: TrustRefusal | null = null;

    private unreadableFile(err: unknown): TrustRefusal {
        return new TrustRefusal("trust_unreadable", `${this.filePath} can't be read (${err instanceof Error ? err.message : String(err)})`);
    }

    /** Loads the identity key and the mesh, making each the first time. Everything else waits for it. */
    ready(): Promise<void> {
        return (this.loading ??= this.load().catch((err) => {
            this.loading = null;
            throw err;
        }));
    }

    private async load(): Promise<void> {
        if (this.unreadable) throw this.unreadable;
        this.identity = await this.loadIdentity();
        this.seal = await this.loadSealKey();
        this.ownComputerId = await computerIdOf(this.identity.publicKeyBase64Url);
        this.ownToken();
        // nothing else touches the mesh before this: every change waits for ready()
        const stored = this.state.mesh;
        if (stored) {
            try {
                this.mesh = await meshFrom(stored);
            } catch (err) {
                this.unreadable = this.unreadableFile(err);
                throw this.unreadable;
            }
            return;
        }
        await this.#take({ ...(await MeshKey.create()), secret: freshSecret(), endorsement: null, rotatedHere: false, removedHere: [] });
    }

    // ── identity ──

    getIdentityKeyPair(): Promise<DaemonIdentityKeyPair> {
        return this.ready().then(() => this.identity!);
    }

    /** this computer's Cloud id: a hash of its identity key. Only after ready(). */
    computerId(): string {
        if (!this.ownComputerId) throw new Error("The Cloud trust store isn't loaded yet");
        return this.ownComputerId;
    }

    daemonToken(): string {
        return this.ownToken();
    }

    /** what this computer publishes for a rotation to be sealed to it. Only after ready(). */
    sealPublicKey(): string {
        if (!this.seal) throw new Error("The Cloud trust store isn't loaded yet");
        return this.seal.publicKey;
    }

    daemonTokenHash(): string {
        return tokenHash(this.ownToken());
    }

    // ── the mesh ──

    /** the mesh as it stands. Only after ready(). */
    meshView(): MeshView {
        const mesh = this.current();
        const { record } = Verified.expect(mesh.record, "link_record");
        return { meshId: mesh.meshKey.meshId, meshPublicKey: mesh.meshKey.publicKey, epoch: record.epoch, record: mesh.record, endorsed: mesh.endorsement !== null };
    }

    /** the link while the mesh is linked, else null */
    async link(): Promise<LinkView | null> {
        await this.ready();
        const view = this.meshView();
        const { record } = Verified.expect(view.record, "link_record");
        if (!record.linked) return null;
        const computerId = this.computerId();
        return {
            ...view,
            target: { ...record.linked },
            controllers: record.controllers.map((c) => ({ ...c })),
            rp: relyingPartyOf(record.linked.appOrigin),
            computerId,
            linkId: await linkIdOf(view.meshId, record.epoch, computerId),
        };
    }

    isLinked(): boolean {
        return this.mesh !== null && Verified.expect(this.mesh.record, "link_record").record.linked !== null;
    }

    /** linked, but no passkey has certified this mesh's current key yet (after an unpair) */
    needsEndorsement(): boolean {
        return this.isLinked() && this.current().endorsement === null;
    }

    /** the 32-byte key this mesh's facts are sealed with */
    meshSecretBytes(): Uint8Array<ArrayBuffer> {
        return base64UrlDecode(this.current().secret);
    }

    /** the mesh key's certificate that `identityPublicKey` is computer `computerId` of this mesh, named `name` */
    memberCert(computerId: string, identityPublicKey: string, name: string): Promise<string> {
        return this.current().meshKey.certifyMember(computerId, identityPublicKey, name);
    }

    /** a computer's Cloud binding for the record as it stands */
    linkIdFor(computerId: string): Promise<string> {
        const view = this.meshView();
        return linkIdOf(view.meshId, view.epoch, computerId);
    }

    /** what a paired computer is handed; null until loaded */
    handover(): MeshHandover | null {
        const stored = this.state.mesh;
        if (!this.mesh || !stored) return null;
        return {
            key: stored.key,
            secret: stored.secret,
            record: structuredClone(stored.record),
            endorsement: stored.endorsement && structuredClone(stored.endorsement),
            removedHere: structuredClone(stored.removedHere),
            revokedGrants: this.liveRevocations(),
            grantsRefusedUntil: this.grantsRefusedUntil() ?? 0,
        };
    }

    // ── linking ──

    /** A one-use secret S for one link to these origins, for ten minutes; a newer one replaces it. */
    async startLink(target: { cloudOrigin: string; appOrigin: string }): Promise<{ fragment: string; secretHash: string; meshId: string; userCode: string; expiresAt: number }> {
        await this.ready();
        const pending = await PendingLink.create({ meshId: this.current().meshKey.meshId, cloudOrigin: target.cloudOrigin, appOrigin: target.appOrigin, now: Date.now() });
        this.pending = pending;
        return { fragment: pending.fragment, secretHash: pending.secretHash, meshId: pending.meshId, userCode: pending.userCode, expiresAt: pending.expiresAt };
    }

    /**
     * Checks a link answer Cloud relayed against this computer's S, which it
     * spends whether the answer holds or not, and links the mesh with the
     * passkey it pins, added to the ones it trusts. accountId is only a label
     * for routing: Cloud names it, so it never changes which passkeys count.
     */
    async finishLink(answer: Untrusted, accountId: string): Promise<VerifiedLinkApproval> {
        await this.ready();
        const pending = this.pending;
        this.pending = null;
        if (!pending || pending.used || pending.expiresAt <= Date.now()) throw new TrustRefusal("link_not_started", "No link was started here, or it expired");
        const approval = await verifyLinkAnswer({ pending, answer, now: Date.now() });
        await this.serial(async () => {
            const mesh = this.current();
            if (pending.meshId !== mesh.meshKey.meshId) throw new TrustRefusal("mesh_changed", "This computer's mesh changed since the link started");
            const { record } = Verified.expect(mesh.record, "link_record");
            const { controller } = Verified.expect(approval, "link_approval");
            if (record.controllers.length >= MESH_PASSKEYS_MAX && !record.controllers.some((c) => c.credentialId === controller.credentialId)) {
                throw new TrustRefusal("too_many_passkeys", `A computer trusts at most ${MESH_PASSKEYS_MAX} passkeys`);
            }
            const { endorsement } = Verified.expect(approval, "link_approval");
            const next = await mesh.meshKey.link(mesh.record, approval, accountId);
            await this.#take({ ...mesh, record: next, endorsement, removedHere: removedBy(mesh.removedHere, mesh.record, next) });
        });
        return approval;
    }

    /** Unlinks the whole mesh: no account, no passkeys. Whatever Cloud says after, this stands. */
    unlink(): Promise<void> {
        return this.serial(async () => {
            const mesh = this.current();
            const record = await mesh.meshKey.unlink(mesh.record);
            if (record !== mesh.record) await this.#take({ ...mesh, record, removedHere: removedBy(mesh.removedHere, mesh.record, record) });
        });
    }

    /** Stops trusting one passkey on every computer of the mesh; the new epoch. */
    removePasskey(credentialId: string): Promise<number> {
        return this.serial(async () => {
            const mesh = this.current();
            const { record } = Verified.expect(mesh.record, "link_record");
            if (!record.linked) throw new TrustRefusal("not_linked", "This computer isn't linked");
            if (!record.controllers.some((c) => c.credentialId === credentialId)) throw new TrustRefusal("unknown_passkey", "This computer doesn't trust that passkey");
            if (record.controllers.length === 1) throw new TrustRefusal("last_passkey", "That's the last passkey: unlink instead");
            const next = await mesh.meshKey.removePasskey(mesh.record, credentialId);
            await this.#take({ ...mesh, record: next, removedHere: removedBy(mesh.removedHere, mesh.record, next) });
            return Verified.expect(next, "link_record").record.epoch;
        });
    }

    /** the pass a session touch asked for, signed by mesh `meshId`'s key while it's this computer's mesh (`MeshKey.browserPass`) */
    async browserPass(session: VerifiedSession, meshId: string, now: number): Promise<BrowserPass | null> {
        await this.ready();
        const mesh = this.current();
        if (mesh.meshKey.meshId !== meshId) throw new TrustRefusal("mesh_changed", "This computer's mesh changed during the session");
        return mesh.meshKey.browserPass(session, mesh.record, now);
    }

    // ── the mesh across paired computers ──

    /**
     * A paired computer's mesh. A rotation, the same mesh or a sibling rotation
     * settle by the door's rule (settleMesh). Two unrelated meshes meet when
     * computers pair (`join`): the group's wins, unless only the joiner's is
     * linked and the group's was never linked or rotated (epoch 0), so the
     * group can still take it as it keeps up. Keeping up (`sync`), only a mesh
     * at epoch 0 gives way to an unrelated one, as on computers that paired
     * before they had one (the greater id between two of those): a computer
     * taken out keeps its own key and its token at a computer that hasn't
     * heard yet, and must not hand a mesh of its own through it. Whether
     * anything changed.
     */
    takeMesh(handed: Untrusted, how: "join" | "sync"): Promise<boolean> {
        return this.serial(async () => {
            const h = decode(meshHandover, handed, "mesh");
            const meshKey = await MeshKey.fromPairing(h.key);
            const record = await verifyLinkRecord({ signed: untrusted(h.record), meshKey });
            // a peer's word that a passkey linked its mesh counts only if the touch checks against that mesh's record
            const endorsement = (await endorsedBy(h.endorsement, meshKey.meshId, record, "mesh.endorsement")) ? h.endorsement : null;
            const offered: Mesh = { meshKey, record, secret: h.secret, endorsement, rotatedHere: false, removedHere: [] };
            const mine = this.current();
            const mineId = mine.meshKey.meshId;
            const theirsId = meshKey.meshId;

            const mineRecord = Verified.expect(mine.record, "link_record").record;
            const theirRecord = Verified.expect(record, "link_record").record;
            const related = mineId === theirsId || theirRecord.lineage.includes(mineId) || mineRecord.lineage.includes(theirsId)
                || mineRecord.lineage.some((m) => theirRecord.lineage.includes(m));
            if (!related) {
                const theirsWins = how === "join"
                    ? !(mineRecord.linked !== null && theirRecord.linked === null && theirRecord.epoch === 0)
                    : mineRecord.epoch === 0 && (theirRecord.epoch > 0 || theirsId > mineId);
                if (!theirsWins) return false;
                await this.#take(offered);
                this.takeRevocations(h.revokedGrants, h.grantsRefusedUntil);
                return true;
            }

            // the winner's key with the record settled for it, which may hold the passkeys the loser's computer removed too
            const settled = await settleMesh(mine, { ...offered, removedHere: h.removedHere });
            if (settled.meshKey.meshId === mineId) {
                // an endorsement counts only for the mesh it endorsed, and is heard even when the record stays
                const endorsement = mine.endorsement ?? (theirsId === mineId ? offered.endorsement : null);
                // revocations of the same mesh; one that lost to this mesh has no grant that holds here
                const revoked = theirsId === mineId && this.takeRevocations(h.revokedGrants, h.grantsRefusedUntil);
                if (settled.kept === "current" && endorsement === mine.endorsement) return revoked;
                await this.#take({ ...mine, record: settled.record, endorsement });
                return true;
            }
            // a rotation of this mesh, or a sibling rotation that won over this one
            await this.#take({ ...offered, record: settled.record, removedHere: mine.removedHere });
            this.takeRevocations(h.revokedGrants, h.grantsRefusedUntil);
            // this computer's own unpair was in the rotation that lost: it holds only if the winner rotates again
            if (settled.lostRotation && mine.rotatedHere) await this.rotateNow();
            return true;
        });
    }

    /**
     * What a computer of this same mesh said through Cloud: its signed record
     * and revocations (with until when it refuses every grant). The record
     * must verify under this mesh's key, and settles as a paired computer's
     * does. Whether anything changed.
     */
    takeRecord(said: VerifiedMeshFacts): Promise<boolean> {
        return this.serial(async () => {
            const mine = this.current();
            const { meshId, facts } = Verified.expect(said, "mesh_facts");
            if (meshId !== mine.meshKey.meshId) throw new CloudContractError("wrong_target", "facts.meshId", "facts of another mesh");
            const told = decode(trustFacts, facts, "facts");
            const record = await verifyLinkRecord({ signed: untrusted(told.record), meshKey: mine.meshKey });
            const changed = this.takeRevocations(told.revokedGrants, told.grantsRefusedUntil);
            const next = await settleRelayedRecord(mine, record);
            if (next === mine.record) return changed;
            await this.#take({ ...mine, record: next });
            return true;
        });
    }

    /**
     * A rotation of this mesh another computer sealed to this one, as Cloud
     * handed it over: the door opens it only with a passkey endorsement of the
     * new mesh by one this mesh trusts, and it settles as a paired computer's
     * would. Who the sealer says is in the mesh goes to `takeMembers` first,
     * as a paired computer's lines come before its mesh: nothing that follows
     * the new mesh lists or seals to a computer the rotation took out. The
     * mesh this computer is on, handed over before a passkey endorsed it, is
     * opened for that endorsement; one it holds endorsed, or one it moved
     * past, isn't opened. Whether anything changed.
     */
    takeRotation(sealed: Untrusted, takeMembers: (members: Untrusted) => Promise<unknown>): Promise<boolean> {
        return this.serial(async () => {
            const mine = this.current();
            const offeredId = decode(sealedRotation, sealed, "rotation").meshId;
            const { lineage } = Verified.expect(mine.record, "link_record").record;
            const sameMesh = offeredId === mine.meshKey.meshId;
            if ((sameMesh && mine.endorsement !== null) || lineage.includes(offeredId)) return false;
            const opened = await openMeshRotation({ sealed, sealKey: this.ownSeal(), current: mine.record });
            await takeMembers(opened.members);
            if (sameMesh) {
                await this.#take({ ...mine, record: await settleRelayedRecord(mine, opened.mesh.record), endorsement: opened.endorsement });
                return true;
            }
            const offered: Mesh = { ...opened.mesh, secret: opened.secret, endorsement: opened.endorsement, rotatedHere: false, removedHere: mine.removedHere };
            const settled = await settleMesh(mine, { ...offered, removedHere: [] });
            if (settled.kept === "current") return false;
            await this.#take({ ...(settled.meshKey.meshId === mine.meshKey.meshId ? mine : offered), record: settled.record });
            // this computer's own unpair was in the rotation that lost: it holds only if the winner rotates again
            if (settled.lostRotation && mine.rotatedHere) await this.rotateNow();
            return true;
        });
    }

    /** The mesh this computer is on, sealed to a computer's published seal key with who is in it (`members`); null until a passkey endorsed it. */
    async sealRotation(to: string, members: unknown): Promise<SealedRotation | null> {
        await this.ready();
        const mesh = this.current();
        if (!mesh.endorsement) return null;
        return sealMeshRotation({ to, mesh, secret: mesh.secret, endorsement: mesh.endorsement, members });
    }

    /**
     * A computer left the mesh: those that stay get a new key, so whatever the
     * one that left kept can't speak for them. The link stands; a passkey
     * endorses the new key the next time the owner links.
     */
    rotateMesh(): Promise<void> {
        return this.serial(() => this.rotateNow());
    }

    private async rotateNow(): Promise<void> {
        const mesh = this.current();
        const next = await mesh.meshKey.rotate(mesh.record);
        await this.#take({ ...next, secret: freshSecret(), endorsement: null, rotatedHere: true, removedHere: mesh.removedHere });
    }

    /**
     * This computer left its mesh: it starts a lone, unlinked one. It keeps
     * nothing of the one it left, so pairing again later joins like any
     * other computer.
     */
    resetMesh(): Promise<void> {
        return this.serial(async () => {
            await this.#take({ ...(await MeshKey.create()), secret: freshSecret(), endorsement: null, rotatedHere: false, removedHere: [] });
        });
    }

    // ── MCP grants ──

    /**
     * Keeps a grant the door verified, so the owner can see and revoke it.
     * Expired and revoked grants make room; past that a new grant is refused,
     * since one the owner can't see is one they can't revoke.
     */
    recordGrant(proof: VerifiedMcpGrant): void {
        const { grant, credentialId } = Verified.expect(proof, "mcp_grant");
        if (this.isRevoked(grant.grantId)) return;
        const known = this.state.grants.find((g) => g.grant.grantId === grant.grantId);
        if (known && JSON.stringify(known.grant) === JSON.stringify(grant) && known.credentialId === credentialId) return;
        const now = Date.now();
        const kept = this.state.grants.filter((g) => g.grant.grantId !== grant.grantId && g.grant.expiresAt > now && !this.isRevoked(g.grant.grantId));
        if (kept.length >= GRANTS_MAX) {
            throw new TrustRefusal("too_many_grants", `This computer already has ${GRANTS_MAX} MCP grants: revoke one before adding another`);
        }
        const grants = [...kept, { grant: structuredClone(grant), credentialId }];
        this.commit({ ...this.state, grants });
        this.changed();
    }

    grants(): GrantView[] {
        const now = Date.now();
        return this.state.grants
            .filter((g) => g.grant.expiresAt > now)
            .map(({ grant, credentialId }) => ({
                grantId: grant.grantId, clientName: grant.clientName, computerId: grant.computerId, scopes: [...grant.scopes], expiresAt: grant.expiresAt, credentialId,
                revoked: this.isRevoked(grant.grantId),
            }));
    }

    isRevoked(grantId: string): boolean {
        return this.liveRevocations().some((r) => r.grantId === grantId);
    }

    /** Until when every grant is refused, because a live revocation had to be let go; null while grants are judged one by one. */
    grantsRefusedUntil(): number | null {
        const until = this.state.mesh?.grantsRefusedUntil ?? 0;
        return until > Date.now() ? until : null;
    }

    /** Revokes a grant on every computer of the mesh, the one it's for included, as they hear it. */
    revokeGrant(grantId: string): void {
        id(grantId, "grantId");
        this.takeRevocations([{ grantId, until: Date.now() + MCP_GRANT_MAX_MS }]);
    }

    private liveRevocations(): RevokedGrant[] {
        const now = Date.now();
        return (this.state.mesh?.revokedGrants ?? []).filter((r) => r.until > now).map((r) => ({ ...r }));
    }

    /** revocations of the mesh this computer holds, and until when a computer of it refuses every grant */
    private takeRevocations(handed: readonly RevokedGrant[], refusedUntil = 0): boolean {
        if (this.unreadable) throw this.unreadable;
        const mesh = this.state.mesh;
        if (!mesh) throw new Error("The Cloud trust store isn't loaded yet");
        const now = Date.now();
        const merged = new Map(this.liveRevocations().map((r) => [r.grantId, r.until]));
        let added = false;
        const horizon = now + MCP_GRANT_MAX_MS;
        for (const r of handed) {
            if (r.until <= now) continue;
            const kept = merged.get(r.grantId);
            // a peer whose clock runs ahead hands a time past this computer's
            // horizon: the revocation stands, kept to the horizon, and isn't
            // stretched again on each handover; the peer's own time is taken
            // once this clock reaches it
            if (r.until > horizon && kept !== undefined) continue;
            const until = Math.min(r.until, horizon);
            if ((kept ?? 0) >= until) continue;
            merged.set(r.grantId, until);
            added = true;
        }
        // a peer let go of revocations this computer may never have heard: it refuses as long
        const refused = Math.min(refusedUntil, horizon);
        if (!added && (refused <= now || refused <= mesh.grantsRefusedUntil)) return false;
        const revokedGrants = [...merged].map(([grantId, until]) => ({ grantId, until })).sort((a, b) => a.until - b.until);
        // never forget a revocation that still counts: past the limit, the
        // soonest to run out are let go and every grant is refused until they would have
        const letGo = revokedGrants.splice(0, Math.max(0, revokedGrants.length - REVOKED_MAX));
        const grantsRefusedUntil = Math.max(mesh.grantsRefusedUntil, letGo.at(-1)?.until ?? 0, refused);
        this.commit({ ...this.state, mesh: { ...mesh, revokedGrants, grantsRefusedUntil } });
        this.changed();
        return true;
    }

    // ── changes ──

    /** Calls `listener` after every change to the mesh, its link or the grants. */
    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private changed(): void {
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch (err) {
                // quiet: one listener's failure is its own; the change stands for the rest
                logger.error("[CloudTrustStore] a change listener failed:", err);
            }
        }
    }

    // ── internals ──

    private current(): Mesh {
        if (!this.mesh) throw new Error("The Cloud trust store isn't loaded yet");
        return this.mesh;
    }

    /** runs a mesh change once the store is loaded and every earlier change is done */
    private serial<T>(run: () => Promise<T>): Promise<T> {
        const go = () => this.ready().then(run);
        const next = this.queue.then(go, go);
        // quiet: the caller gets the rejection from `next`; the queue only keeps the order
        this.queue = next.catch(() => undefined);
        return next;
    }

    /** the one way the mesh changes: to a record the door made or checked, under its own key */
    async #take(mesh: Mesh): Promise<void> {
        const signed = Verified.expect(mesh.record, "link_record");
        if (signed.record.meshId !== mesh.meshKey.meshId) throw new CloudContractError("wrong_target", "record.meshId");
        const before = this.mesh;
        if (before && before.meshKey.meshId === mesh.meshKey.meshId && signed.record.epoch < Verified.expect(before.record, "link_record").record.epoch) {
            throw new CloudContractError("wrong_target", "record.epoch", "older than the record kept");
        }
        // a removal made here stays this computer's while the record holds it
        const removed = new Set(signed.record.removed.map(removedKey));
        const removedHere = mesh.removedHere.filter((r) => removed.has(removedKey(r)));
        const key = await mesh.meshKey.exportForPairing();
        // revocations and grants are of one mesh: those of a mesh left behind never hold again
        const same = before?.meshKey.meshId === mesh.meshKey.meshId ? this.state.mesh : null;
        const stored: StoredMesh = {
            key,
            secret: mesh.secret,
            record: structuredClone(signed),
            endorsement: mesh.endorsement && structuredClone(mesh.endorsement),
            rotatedHere: mesh.rotatedHere,
            removedHere: structuredClone(removedHere),
            revokedGrants: same?.revokedGrants ?? [],
            grantsRefusedUntil: same?.grantsRefusedUntil ?? 0,
        };
        const grants = this.state.grants.filter((g) => g.grant.meshId === mesh.meshKey.meshId);
        this.commit({ ...this.state, mesh: stored, grants });
        this.mesh = { ...mesh, removedHere };
        if (before && before.meshKey.meshId !== mesh.meshKey.meshId) this.pending = null;
        this.changed();
    }

    /** Writes the next state, then takes it: a failed write leaves the old one in memory as on disk. */
    private commit(next: TrustState): void {
        if (this.unreadable) throw this.unreadable;
        ensurePrivateDir(path.dirname(this.filePath));
        writeJsonAtomicSync(this.filePath, next, { mode: 0o600 });
        if (process.platform !== "win32") {
            try {
                fs.chmodSync(this.filePath, 0o600);
            } catch {
                // quiet: best-effort permission tightening on non-POSIX filesystems
            }
        }
        this.state = next;
    }

    private ownSeal(): SealKey {
        if (!this.seal) throw new Error("The Cloud trust store isn't loaded yet");
        return this.seal;
    }

    private async loadSealKey(): Promise<SealKey> {
        const kept = this.state.sealKey;
        if (kept) {
            try {
                return await SealKey.fromStored(kept);
            } catch (err) {
                this.unreadable = this.unreadableFile(err);
                throw this.unreadable;
            }
        }
        const made = await SealKey.create();
        this.commit({ ...this.state, sealKey: made.export() });
        return made;
    }

    private ownToken(): string {
        if (this.state.daemonToken) return this.state.daemonToken;
        const made = base64UrlEncode(randomBytes(32));
        this.commit({ ...this.state, daemonToken: made });
        return made;
    }

    private async loadIdentity(): Promise<DaemonIdentityKeyPair> {
        const kept = this.state.identityKey;
        if (kept) {
            let privateKey: CryptoKey;
            try {
                privateKey = await crypto.subtle.importKey("pkcs8", base64UrlDecode(kept.privateKeyPkcs8), { name: "Ed25519" }, false, ["sign"]);
            } catch (err) {
                this.unreadable = this.unreadableFile(err);
                throw this.unreadable;
            }
            return { publicKeyRaw: base64UrlDecode(kept.publicKey), publicKeyBase64Url: kept.publicKey, privateKey };
        }
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const publicKeyRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
        const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
        const identityKey = { publicKey: base64UrlEncode(publicKeyRaw), privateKeyPkcs8: base64UrlEncode(pkcs8) };
        this.commit({ ...this.state, identityKey });
        return { publicKeyRaw, publicKeyBase64Url: identityKey.publicKey, privateKey: pair.privateKey };
    }
}

/** the trust file as kept; a missing one is fresh, and one that won't read throws */
function readTrustFile(file: string): TrustState {
    let raw: string;
    try {
        raw = fs.readFileSync(file, "utf8");
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(EMPTY_STATE);
        throw err;
    }
    // the codec holds version to 3
    return { ...decode(trustState, parseJson(raw, TRUST_FILE_MAX_BYTES), "trust"), version: 3 };
}

async function meshFrom(stored: StoredMesh): Promise<Mesh> {
    const meshKey = await MeshKey.fromPairing(stored.key);
    const record = await verifyLinkRecord({ signed: untrusted(stored.record), meshKey });
    return { meshKey, record, secret: stored.secret, endorsement: stored.endorsement, rotatedHere: stored.rotatedHere, removedHere: stored.removedHere };
}

function freshSecret(): string {
    return base64UrlEncode(randomBytes(32));
}

/** a computer's binding for one link record: new with every record, so Cloud fences the old socket */
export function linkIdOf(meshId: string, epoch: number, computerId: string): Promise<string> {
    return canonDigestB64("pb-link-id-v1", [meshId, epoch, computerId]);
}

/** as Cloud hashes a daemon token: base64url SHA-256 of its text */
export function tokenHash(token: string): string {
    return base64UrlEncode(createHash("sha256").update(token).digest());
}
