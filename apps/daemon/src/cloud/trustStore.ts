// What this computer trusts for Paperboard Cloud, and the one place that changes it.
//
// Cloud is a relay, never a trust root. Each computer signs with its own
// identity key; who belongs is the paired list (peers), which every paired
// computer holds. The link and the passkeys it trusts are lines of that list
// (peers/linkLines.ts), so they reach every paired computer the way the list
// does, and a computer only meeting the others through Cloud gets them in
// facts a listed computer signed and sealed to it. A passkey line is written
// only here, from a link answer the signing door checked against this
// computer's own one-use secret, so a hacked Cloud can't put its own key in,
// and nothing Cloud says (a 401, an unlink, a missing row) takes trust away.
//
// The trust file keeps what is this computer's alone: its identity key, its
// seal key, its daemon token and the MCP grants it took. Only this file
// writes CLOUD_TRUST_FILE (scripts/gate/check-trust-door.ts).

import { createHash, randomBytes } from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
    b64,
    b64_32,
    canonDigestB64,
    computerIdOf,
    type Controller,
    credentialId as credentialIdCodec,
    decode,
    id,
    int,
    LINK_PASSKEYS_MAX,
    type LinkTarget,
    type LinkTrust,
    list,
    MCP_GRANT_MAX_MS,
    type McpGrant,
    mcpGrant,
    type Member,
    nullable,
    object,
    PendingLink,
    parseJson,
    type RelyingParty,
    relyingPartyOf,
    SealKey,
    text,
    type Untrusted,
    Verified,
    verifyLinkAnswer,
    type VerifiedLinkApproval,
    type VerifiedMcpGrant,
} from "@mileniumhq/paperapi/cloud/trust";
import { base64UrlDecode, base64UrlEncode } from "@mileniumhq/paperapi/cloud";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { logger } from "../core/logger";
import { writeJsonAtomicSync } from "../core/storage";
import { ensurePrivateDir } from "../core/paths";
import { isRevokedIn, LINK_KEY, linkIn, newMeshId, passkeyKey, revokedKey } from "../peers/linkLines";

export const CLOUD_TRUST_FILE = "cloud_trust.json";
const GRANTS_MAX = 256;
/** far past what the file holds at its limits; a bigger one isn't this file */
const TRUST_FILE_MAX_BYTES = 4 * 1024 * 1024;

/** Why a trust change was refused; `code` goes to the desktop as is. */
export class TrustRefusal extends Error {
    constructor(
        readonly code: "link_not_started" | "not_linked" | "unknown_passkey" | "last_passkey" | "too_many_passkeys" | "too_many_grants" | "trust_unreadable",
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

interface StoredGrant {
    grant: McpGrant;
    credentialId: string;
}

interface TrustState {
    version: 4;
    identityKey: { publicKey: string; privateKeyPkcs8: string } | null;
    /** this computer's seal key (SealKey.export): facts through Cloud are sealed to it */
    sealKey: string | null;
    /** the one daemon token this computer has; only its hash ever leaves */
    daemonToken: string | null;
    grants: StoredGrant[];
}

const trustState = object({
    version: int(4, 4),
    identityKey: nullable(object({ publicKey: b64_32, privateKeyPkcs8: b64(ED25519_PKCS8_BYTES) })),
    sealKey: nullable(b64(SEAL_KEY_BYTES)),
    daemonToken: nullable(text(64)),
    grants: list(object({ grant: mcpGrant, credentialId: credentialIdCodec }), GRANTS_MAX),
});

const EMPTY_STATE: TrustState = { version: 4, identityKey: null, sealKey: null, daemonToken: null, grants: [] };

// ---------------------------------------------------------------------------
// What other parts read
// ---------------------------------------------------------------------------

export interface DaemonIdentityKeyPair {
    publicKeyRaw: Uint8Array<ArrayBuffer>;
    publicKeyBase64Url: string;
    privateKey: CryptoKey;
}

/** The paired list, as the trust store reads and writes its link lines (Peers gives it). */
export interface LinkPort {
    lines(): readonly SharedLine[];
    /** starts each line anew, or ends it, as this computer, and tells the paired computers */
    write(changes: readonly ({ key: string; value: unknown } | { key: string; end: true })[]): void;
    /** the paired computers by identity key, this one too */
    members(): Member[];
    /** a computer this one lists (itself too) by its Cloud id: its identity key, or null */
    identityKey(computerId: string): Promise<string | null>;
    /** calls `listener` after every change to the list, whoever made it */
    onChange(listener: () => void): () => void;
}

/** the link while there is one */
export interface LinkView {
    target: LinkTarget;
    /** the label Cloud groups the linked computers under; new with each link */
    meshId: string;
    passkeys: Controller[];
    /** where the passkeys sign: Cloud's web app */
    rp: RelyingParty;
    /** this computer's Cloud id */
    computerId: string;
    /** this computer's Cloud binding for this link: new with each link, so Cloud fences an old socket */
    linkId: string;
    /** changes whenever which passkeys count does, so sessions they opened end */
    revision: string;
}

export interface GrantView {
    grantId: string;
    clientName: string;
    computerId: string;
    scopes: string[];
    expiresAt: number;
    credentialId: string;
    /** revoked on some paired computer */
    revoked: boolean;
}

export class CloudTrustStore {
    private readonly filePath: string;
    private state: TrustState;
    private identity: DaemonIdentityKeyPair | null = null;
    private seal: SealKey | null = null;
    private ownComputerId: string | null = null;
    private loading: Promise<void> | null = null;
    private pending: PendingLink | null = null;
    private readonly listeners = new Set<() => void>();

    constructor(dir: string, private readonly paired: LinkPort) {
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
     * computer's identity, so Cloud stays off and nothing writes over it
     * until someone fixes or removes it.
     */
    private unreadable: TrustRefusal | null = null;

    private unreadableFile(err: unknown): TrustRefusal {
        return new TrustRefusal("trust_unreadable", `${this.filePath} can't be read (${err instanceof Error ? err.message : String(err)})`);
    }

    /** Loads the identity and seal keys, making each the first time. Everything else waits for it. */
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

    daemonTokenHash(): string {
        return tokenHash(this.ownToken());
    }

    /** this computer's seal key: facts through Cloud open with it. Only after ready(). */
    sealKey(): SealKey {
        if (!this.seal) throw new Error("The Cloud trust store isn't loaded yet");
        return this.seal;
    }

    // ── the link ──

    /** the link the paired list has, with the passkeys that count; null while there is none. Only after ready(). */
    async link(): Promise<LinkView | null> {
        const found = linkIn(this.paired.lines());
        if (!found) return null;
        const computerId = this.computerId();
        return {
            target: { cloudOrigin: found.link.cloudOrigin, appOrigin: found.link.appOrigin, accountId: found.link.accountId },
            meshId: found.link.meshId,
            passkeys: found.passkeys,
            rp: relyingPartyOf(found.link.appOrigin),
            computerId,
            linkId: await linkIdOf(found.link.meshId, computerId),
            revision: revisionOf(found),
        };
    }

    /** changes whenever the link or which passkeys count does; null while unlinked */
    revision(): string | null {
        const found = linkIn(this.paired.lines());
        return found && revisionOf(found);
    }

    /** what the door's session and grant checks take: the passkeys that count, and where they sign; null while unlinked */
    trust(): LinkTrust | null {
        const found = linkIn(this.paired.lines());
        return found && { passkeys: found.passkeys, rp: relyingPartyOf(found.link.appOrigin) };
    }

    isLinked(): boolean {
        return linkIn(this.paired.lines()) !== null;
    }

    /** the Cloud the paired computers are linked to, or null */
    linkedOrigin(): string | null {
        return linkIn(this.paired.lines())?.link.cloudOrigin ?? null;
    }

    /** the paired computers by identity key, this one too: what a link or unlock touch covers */
    members(): Member[] {
        return this.paired.members();
    }

    /** a computer this one lists, itself too, by Cloud id: its identity key, or null */
    identityKeyOf(computerId: string): Promise<string | null> {
        return this.paired.identityKey(computerId);
    }

    // ── linking ──

    /** A one-use secret S for one link of the paired computers to these origins, for ten minutes; a newer one replaces it. */
    async startLink(target: { cloudOrigin: string; appOrigin: string }): Promise<{ fragment: string; secretHash: string; membersDigest: string; userCode: string; expiresAt: number }> {
        await this.ready();
        const pending = await PendingLink.create({ members: this.paired.members(), cloudOrigin: target.cloudOrigin, appOrigin: target.appOrigin, now: Date.now() });
        this.pending = pending;
        return { fragment: pending.fragment, secretHash: pending.secretHash, membersDigest: pending.membersDigest, userCode: pending.userCode, expiresAt: pending.expiresAt };
    }

    /**
     * Checks a link answer Cloud relayed against this computer's S, which it
     * spends whether the answer holds or not, and trusts the passkey it pins
     * on every paired computer. Linked to the same Cloud and web app, the
     * passkey joins the link; otherwise it starts a new one, and the passkeys
     * of the old one stop counting. accountId is only a label for routing:
     * Cloud names it, so it never changes which passkeys count, and a link
     * keeps the one it started with.
     */
    async finishLink(answer: Untrusted, accountId: string): Promise<VerifiedLinkApproval> {
        await this.ready();
        const pending = this.pending;
        this.pending = null;
        if (!pending || pending.used || pending.expiresAt <= Date.now()) throw new TrustRefusal("link_not_started", "No link was started here, or it expired");
        const approval = await verifyLinkAnswer({ pending, answer, now: Date.now() });
        const { controller, target } = Verified.expect(approval, "link_approval");
        const label = text(200)(accountId, "accountId");
        const found = linkIn(this.paired.lines());
        const same = found && found.link.cloudOrigin === target.cloudOrigin && found.link.appOrigin === target.appOrigin;
        if (same && found.passkeys.length >= LINK_PASSKEYS_MAX && !found.passkeys.some((p) => p.credentialId === controller.credentialId)) {
            throw new TrustRefusal("too_many_passkeys", `A link trusts at most ${LINK_PASSKEYS_MAX} passkeys`);
        }
        const meshId = same ? found.link.meshId : newMeshId();
        this.paired.write([
            ...(same ? [] : [{ key: LINK_KEY, value: { meshId, cloudOrigin: target.cloudOrigin, appOrigin: target.appOrigin, accountId: label } }]),
            { key: passkeyKey(controller.credentialId), value: { meshId, credentialId: controller.credentialId, publicKeyCose: controller.publicKeyCose } },
        ]);
        this.changed();
        return approval;
    }

    /** Unlinks every paired computer: no account, no passkeys. Whatever Cloud says after, this stands. */
    unlink(): void {
        if (!this.paired.lines().some((line) => line.key === LINK_KEY && !line.gone)) return;
        this.paired.write([{ key: LINK_KEY, end: true }]);
        this.changed();
    }

    /** Stops trusting one passkey on every paired computer, until a link touch trusts it again. */
    removePasskey(credentialId: string): void {
        const found = linkIn(this.paired.lines());
        if (!found) throw new TrustRefusal("not_linked", "This computer isn't linked");
        if (!found.passkeys.some((p) => p.credentialId === credentialId)) throw new TrustRefusal("unknown_passkey", "This computer doesn't trust that passkey");
        if (found.passkeys.length === 1) throw new TrustRefusal("last_passkey", "That's the last passkey: unlink instead");
        this.paired.write([{ key: passkeyKey(credentialId), end: true }]);
        this.changed();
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
        this.commit({ ...this.state, grants: [...kept, { grant: structuredClone(grant), credentialId }] });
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
        return isRevokedIn(this.paired.lines(), grantId, Date.now());
    }

    /** Revokes a grant on every paired computer, the one it's for included, as they hear it. */
    revokeGrant(grantId: string): void {
        if (this.isRevoked(grantId)) return;
        this.paired.write([{ key: revokedKey(id(grantId, "grantId")), value: { until: Date.now() + MCP_GRANT_MAX_MS } }]);
        this.changed();
    }

    // ── changes ──

    /** Calls `listener` after every change made here to the link or the grants, and after every change the paired list brings. */
    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        const off = this.paired.onChange(listener);
        return () => {
            this.listeners.delete(listener);
            off();
        };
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
    // the codec holds version to 4
    return { ...decode(trustState, parseJson(raw, TRUST_FILE_MAX_BYTES), "trust"), version: 4 };
}

/** a computer's Cloud binding for one link: new with each link, so Cloud fences the old socket */
export function linkIdOf(meshId: string, computerId: string): Promise<string> {
    return canonDigestB64("pb-link-id-v2", [meshId, computerId]);
}

/** a digest of the link and the passkeys that count, only to notice a change */
function revisionOf(found: NonNullable<ReturnType<typeof linkIn>>): string {
    return base64UrlEncode(createHash("sha256").update(JSON.stringify(found)).digest());
}

/** as Cloud hashes a daemon token: base64url SHA-256 of its text */
export function tokenHash(token: string): string {
    return base64UrlEncode(createHash("sha256").update(token).digest());
}
