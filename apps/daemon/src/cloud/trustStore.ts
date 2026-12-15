// Daemon-local Cloud trust boundary & pinned passkey store.
//
// Security invariant ("can't", not "won't"):
//   The computer is the sole judge of who may access it. Cloud NEVER mints,
//   overrides, or pushes computer trust. Initial linking pins the owner's
//   verified passkey locally. Adding another requires an assertion from a pinned key.
//   A computer paired with a linked one takes that one's pinned passkeys: paired
//   computers already trust each other fully, and the handover comes from the
//   peer over its own authenticated connection, never from Cloud.

import type { PeerCloudKeys, PeerCloudLink } from "@mileniumhq/paperapi/protocol";
import * as fs from "fs";
import * as path from "path";
import { createHash, randomBytes } from "crypto";
import {
    base64UrlDecode,
    base64UrlEncode,
    deviceApprovalChallenge,
    importCosePublicKey,
    verifyWebAuthnAssertion,
    type WebAuthnAssertionPayload,
} from "@mileniumhq/paperapi/cloud";
import { isRecord, readStateFileSync, writeJsonAtomicSync } from "../core/storage";
import { ensurePrivateDir } from "../core/paths";

export const CLOUD_TRUST_FILE = "cloud_trust.json";
/** as long as Cloud keeps a device sign-in open */
const LINK_CHALLENGE_TTL_MS = 10 * 60 * 1000;

export interface PinnedPasskey {
    id: string;
    /** Base64url-encoded COSE public key bytes. */
    publicKeyCose: string;
    /** COSE algorithm identifier (e.g. -7 ES256, -8 EdDSA, -257 RS256). */
    algorithm: number;
    signCount: number;
    name: string;
    pinnedAt: number;
}

export interface PinnedPasskeyInput {
    id: string;
    publicKeyCose: string;
    algorithm?: number;
    name: string;
}

export interface CloudLinkRecord {
    computerId: string;
    accountId: string;
    cloudOrigin: string;
    /** Origin of Cloud's web app, whose host is the passkeys' relying party. */
    appOrigin: string;
    daemonToken: string;
    meshId: string;
    /** Base64url-encoded 32-byte symmetric mesh secret (never sent to Cloud). */
    meshSecret: string;
    linkedAt: number;
}

interface StoredIdentityKey {
    /** Base64url raw 32-byte Ed25519 public key. */
    publicKey: string;
    /** Base64url PKCS#8 Ed25519 private key. */
    privateKeyPkcs8: string;
}

interface CloudTrustState {
    version: 1;
    identityKey: StoredIdentityKey | null;
    link: CloudLinkRecord | null;
    pinnedPasskeys: Record<string, PinnedPasskey>;
    /** Indexed by the authenticated LAN computer, which can relink under a new Cloud id. */
    peerKeys?: Record<string, { computerId: string; publicKey: string }>;
    /** Highest mesh fact version this computer published, so a clock set back can't reuse one. */
    meshVersion?: number;
    /** The daemon token an unlinked computer links with, made here so only its hash ever leaves. */
    pendingToken?: string;
}

export interface DaemonIdentityKeyPair {
    publicKeyRaw: Uint8Array<ArrayBuffer>;
    publicKeyBase64Url: string;
    privateKey: CryptoKey;
}

const EMPTY_STATE: CloudTrustState = {
    version: 1,
    identityKey: null,
    link: null,
    pinnedPasskeys: {},
};

function isPinnedPasskey(v: unknown): v is PinnedPasskey {
    return (
        isRecord(v) &&
        typeof v.id === "string" &&
        v.id.length > 0 &&
        typeof v.publicKeyCose === "string" &&
        v.publicKeyCose.length > 0 &&
        typeof v.algorithm === "number" &&
        typeof v.signCount === "number" &&
        v.signCount >= 0 &&
        typeof v.name === "string" &&
        typeof v.pinnedAt === "number"
    );
}

function isLinkRecord(v: unknown): v is CloudLinkRecord {
    return (
        isRecord(v) &&
        typeof v.computerId === "string" &&
        v.computerId.length > 0 &&
        typeof v.accountId === "string" &&
        v.accountId.length > 0 &&
        typeof v.cloudOrigin === "string" &&
        v.cloudOrigin.length > 0 &&
        typeof v.appOrigin === "string" &&
        v.appOrigin.length > 0 &&
        typeof v.daemonToken === "string" &&
        v.daemonToken.length > 0 &&
        typeof v.meshId === "string" &&
        v.meshId.length > 0 &&
        typeof v.meshSecret === "string" &&
        v.meshSecret.length > 0 &&
        typeof v.linkedAt === "number"
    );
}

function isStoredIdentityKey(v: unknown): v is StoredIdentityKey {
    return (
        isRecord(v) &&
        typeof v.publicKey === "string" &&
        v.publicKey.length > 0 &&
        typeof v.privateKeyPkcs8 === "string" &&
        v.privateKeyPkcs8.length > 0
    );
}

function isTrustState(v: unknown): v is CloudTrustState {
    if (!isRecord(v) || v.version !== 1) return false;
    if (v.identityKey !== null && !isStoredIdentityKey(v.identityKey)) return false;
    if (v.link !== null && !isLinkRecord(v.link)) return false;
    if (v.peerKeys !== undefined) {
        if (!isRecord(v.peerKeys)) return false;
        for (const peer of Object.values(v.peerKeys)) {
            if (!isRecord(peer) || typeof peer.computerId !== "string" || !isKey(peer.publicKey)) return false;
        }
    }
    if (v.meshVersion !== undefined && (typeof v.meshVersion !== "number" || !Number.isSafeInteger(v.meshVersion))) {
        return false;
    }
    if (v.pendingToken !== undefined && (typeof v.pendingToken !== "string" || !v.pendingToken)) return false;
    if (!isRecord(v.pinnedPasskeys)) return false;
    for (const [k, entry] of Object.entries(v.pinnedPasskeys)) {
        if (!isPinnedPasskey(entry) || entry.id !== k) return false;
    }
    return true;
}

function isKey(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) && base64UrlEncode(base64UrlDecode(value)) === value;
}

export class CloudTrustStore {
    private linkGeneration = 0;
    private linkChallenge?: { challenge: string; expiresAt: number; daemonTokenHash: string };
    private pinChallenge?: { challenge: string; expiresAt: number; passkey: PinnedPasskeyInput };
    private readonly filePath: string;
    private state: CloudTrustState;
    private identityPromise?: Promise<DaemonIdentityKeyPair>;

    constructor(dir: string) {
        ensurePrivateDir(dir);
        this.filePath = path.join(dir, CLOUD_TRUST_FILE);
        const loaded = readStateFileSync<CloudTrustState>(
            this.filePath,
            { ...EMPTY_STATE, pinnedPasskeys: {} },
            "cloud trust store",
            isTrustState,
        );
        this.state = {
            version: 1,
            identityKey: loaded.identityKey ? { ...loaded.identityKey } : null,
            link: loaded.link ? { ...loaded.link } : null,
            pinnedPasskeys: { ...loaded.pinnedPasskeys },
            peerKeys: { ...loaded.peerKeys },
            ...(loaded.meshVersion !== undefined ? { meshVersion: loaded.meshVersion } : {}),
            ...(loaded.pendingToken !== undefined ? { pendingToken: loaded.pendingToken } : {}),
        };
    }

    /** Writes the next state, then takes it: a failed write leaves the old one in memory as on disk. */
    private commit(next: CloudTrustState): void {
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

    /**
     * The one daemon token this computer has: its link's, or, while unlinked,
     * the one it links with next. Cloud only ever gets its hash, so however
     * the computer links (signing in here or through a paired computer),
     * Cloud stores the token the computer already holds.
     */
    private ownToken(): string {
        const token = this.state.link?.daemonToken ?? this.state.pendingToken;
        if (token) return token;
        const made = base64UrlEncode(randomBytes(32));
        this.commit({ ...this.state, pendingToken: made });
        return made;
    }

    /** Ensures the daemon has a persistent Ed25519 identity keypair and returns it. */
    getIdentityKeyPair(): Promise<DaemonIdentityKeyPair> {
        return this.identityPromise ??= this.loadIdentity().catch((err) => {
            this.identityPromise = undefined;
            throw err;
        });
    }

    private async loadIdentity(): Promise<DaemonIdentityKeyPair> {
        if (!this.state.identityKey) {
            const pair = (await globalThis.crypto.subtle.generateKey({ name: "Ed25519" }, true, [
                "sign",
                "verify",
            ])) as CryptoKeyPair;
            const pubRaw = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
            const privPkcs8 = new Uint8Array(
                await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey),
            );
            const identityKey = { publicKey: base64UrlEncode(pubRaw), privateKeyPkcs8: base64UrlEncode(privPkcs8) };
            this.commit({ ...this.state, identityKey });
            const copy = new Uint8Array(new ArrayBuffer(pubRaw.length));
            copy.set(pubRaw);
            const created: DaemonIdentityKeyPair = {
                publicKeyRaw: copy,
                publicKeyBase64Url: identityKey.publicKey,
                privateKey: pair.privateKey,
            };
            return created;
        }

        const pubRaw = base64UrlDecode(this.state.identityKey.publicKey);
        const privPkcs8 = base64UrlDecode(this.state.identityKey.privateKeyPkcs8);
        const privateKey = await globalThis.crypto.subtle.importKey(
            "pkcs8",
            privPkcs8,
            { name: "Ed25519" },
            false,
            ["sign"],
        );
        const loaded: DaemonIdentityKeyPair = {
            publicKeyRaw: pubRaw,
            publicKeyBase64Url: this.state.identityKey.publicKey,
            privateKey,
        };
        return loaded;
    }

    async getIdentityPublicKey(): Promise<string> {
        const pair = await this.getIdentityKeyPair();
        return pair.publicKeyBase64Url;
    }

    getLink(): CloudLinkRecord | null {
        return this.state.link ? { ...this.state.link } : null;
    }

    isLinked(): boolean {
        return this.state.link !== null && Object.keys(this.state.pinnedPasskeys).length > 0;
    }

    listPinnedPasskeys(): PinnedPasskey[] {
        return Object.values(this.state.pinnedPasskeys).map((p) => ({ ...p }));
    }

    getPinnedPasskey(id: string): PinnedPasskey | undefined {
        if (!Object.hasOwn(this.state.pinnedPasskeys, id)) return;
        const found = this.state.pinnedPasskeys[id];
        return found ? { ...found } : undefined;
    }

    getPinnedPasskeyIds(): string[] {
        return Object.keys(this.state.pinnedPasskeys);
    }

    peerOffer(): PeerCloudKeys | undefined {
        const { link, identityKey } = this.state;
        if (!link || !identityKey) return;
        return {
            cloudOrigin: link.cloudOrigin,
            accountId: link.accountId,
            computerId: link.computerId,
            meshId: link.meshId,
            identityPublicKey: identityKey.publicKey,
        };
    }

    getPeerIdentityPublicKey(computerId: string, paired: (id: string) => boolean): string | null {
        for (const [id, peer] of Object.entries(this.state.peerKeys ?? {})) {
            if (peer.computerId === computerId && paired(id)) return peer.publicKey;
        }
        return null;
    }

    /** Only the authenticated LAN peer can update its own Cloud identity. */
    registerPeerIdentityKey(peerId: string, keys: PeerCloudKeys): PeerCloudKeys | undefined {
        const link = this.state.link;
        const offer = this.peerOffer();
        if (!link || !offer || keys.cloudOrigin !== link.cloudOrigin || keys.accountId !== link.accountId ||
            typeof keys.computerId !== "string" || !keys.computerId || keys.computerId === link.computerId ||
            !isKey(keys.identityPublicKey) || typeof keys.meshId !== "string" || !keys.meshId || keys.meshId.length > 256 ||
            (keys.meshSecret !== undefined && !isKey(keys.meshSecret))) return;

        const peers = this.state.peerKeys ?? {};
        if (Object.entries(peers).some(([id, peer]) => id !== peerId && peer.computerId === keys.computerId)) return;
        const known = peers[peerId];
        // A total order makes simultaneous first syncs converge even after a partition.
        const secret = keys.meshSecret;
        let next = link;
        if (secret && (keys.meshId < link.meshId || (keys.meshId === link.meshId && secret < link.meshSecret))) {
            next = { ...link, meshId: keys.meshId, meshSecret: secret };
        }
        if (next !== link || known?.publicKey !== keys.identityPublicKey || known.computerId !== keys.computerId) {
            this.commit({
                ...this.state,
                link: next,
                peerKeys: { ...peers, [peerId]: { computerId: keys.computerId, publicKey: keys.identityPublicKey } },
            });
        }
        return { ...offer, meshId: next.meshId, meshSecret: next.meshSecret };
    }

    /** The next mesh fact version: past every one published before, even if the clock went back. */
    nextMeshVersion(): number {
        const version = Math.max((this.state.meshVersion ?? 0) + 1, Date.now());
        this.commit({ ...this.state, meshVersion: version });
        return version;
    }

    /** Cloud holds a newer envelope of ours (from before a restore): number past it. */
    raiseMeshVersion(published: number): void {
        if (!Number.isSafeInteger(published) || published <= (this.state.meshVersion ?? 0)) return;
        this.commit({ ...this.state, meshVersion: published });
    }

    getMeshSecretBytes(): Uint8Array<ArrayBuffer> {
        if (!this.state.link) {
            throw new Error("Computer is not linked to Paperboard Cloud");
        }
        return base64UrlDecode(this.state.link.meshSecret);
    }

    private async validatePasskeyInput(input: PinnedPasskeyInput): Promise<PinnedPasskey> {
        if (!input?.id || typeof input.id !== "string") {
            throw new Error("Passkey id is required");
        }
        if (!input.publicKeyCose || typeof input.publicKeyCose !== "string") {
            throw new Error("Passkey COSE public key is required");
        }
        const imported = await importCosePublicKey(base64UrlDecode(input.publicKeyCose));
        if (input.algorithm !== undefined && input.algorithm !== imported.algorithm) {
            throw new Error(
                `Passkey algorithm mismatch: declared ${input.algorithm}, COSE key is ${imported.algorithm}`,
            );
        }
        return {
            id: input.id,
            publicKeyCose: input.publicKeyCose,
            algorithm: imported.algorithm,
            signCount: 0,
            name: typeof input.name === "string" && input.name ? input.name : "Passkey",
            pinnedAt: Date.now(),
        };
    }

    // the owner signs it in the browser as they approve the app's sign-in, so
    // it lasts as long as that sign-in can
    issueLinkChallenge() {
        const daemonTokenHash = tokenHash(this.ownToken());
        this.linkGeneration++;
        this.linkChallenge = { ...freshChallenge(LINK_CHALLENGE_TTL_MS), daemonTokenHash };
        return { ...this.linkChallenge };
    }

    issuePinChallenge(passkey: PinnedPasskeyInput) {
        if (!this.isLinked()) throw new Error("Computer is not linked");
        if (!passkey?.id || !passkey.publicKeyCose) throw new Error("Missing passkey");
        const proof = freshChallenge();
        this.pinChallenge = { ...proof, passkey: { ...passkey } };
        return proof;
    }

    async linkLocal(opts: {
        computerId: string;
        accountId: string;
        cloudOrigin: string;
        appOrigin: string;
        meshId: string;
        passkey: PinnedPasskeyInput;
        assertion: WebAuthnAssertionPayload;
        /** Cloud's nonce for the sign-in approval the passkey signed along with this computer's challenge */
        approvalNonce: string;
    }): Promise<CloudLinkRecord> {
        const generation = this.linkGeneration;
        const proof = this.linkChallenge;
        this.linkChallenge = undefined;
        if (!proof || proof.expiresAt <= Date.now()) throw new Error("Missing or expired link challenge");
        const origin = webOrigin(opts.cloudOrigin);
        const appOrigin = webOrigin(opts.appOrigin);
        if (!opts.accountId || !opts.computerId || !opts.meshId || !opts.approvalNonce) {
            throw new Error("Invalid Cloud link");
        }
        const passkey = await this.validatePasskeyInput(opts.passkey);
        const signed = await deviceApprovalChallenge(opts.approvalNonce, proof.challenge);
        const verified = await verifyProof(appOrigin, signed, passkey, opts.assertion);
        await this.getIdentityKeyPair();
        // Cloud stored the hash of the token held when the challenge was made; a
        // paired computer may have linked this one with that same token since
        const daemonToken = this.state.link?.daemonToken ?? this.state.pendingToken;
        if (this.linkGeneration !== generation || proof.expiresAt <= Date.now() ||
            !daemonToken || tokenHash(daemonToken) !== proof.daemonTokenHash) throw new Error("Link challenge superseded or expired");
        const previous = this.state.link;
        const sameMesh = previous?.accountId === opts.accountId && previous.cloudOrigin === origin && previous.meshId === opts.meshId;
        const link: CloudLinkRecord = {
            computerId: opts.computerId,
            accountId: opts.accountId,
            cloudOrigin: origin,
            appOrigin,
            daemonToken,
            meshId: opts.meshId,
            meshSecret: sameMesh ? previous.meshSecret : base64UrlEncode(randomBytes(32)),
            linkedAt: Date.now(),
        };
        this.commit({
            ...withoutPendingToken(this.state),
            peerKeys: sameMesh ? this.state.peerKeys : {},
            link,
            pinnedPasskeys: { [passkey.id]: { ...passkey, signCount: verified.signCount } },
        });
        this.pinChallenge = undefined;
        return { ...link };
    }

    /**
     * What this unlinked computer asks a linked peer with: its identity key
     * and the hash of a daemon token it made for itself. Null while it is
     * linked, or before its identity key exists.
     */
    joinRequest(): { identityPublicKey: string; daemonTokenHash: string } | null {
        if (this.state.link || !this.state.identityKey) return null;
        return { identityPublicKey: this.state.identityKey.publicKey, daemonTokenHash: tokenHash(this.ownToken()) };
    }

    /**
     * What a peer that asked to join gets once Cloud took it: this computer's
     * account, mesh and pinned passkeys. Null while this one isn't linked.
     */
    handover(peerComputerId: string, daemonTokenHash: string): PeerCloudLink | null {
        const link = this.state.link;
        if (!link || !this.isLinked()) return null;
        return {
            computerId: peerComputerId,
            accountId: link.accountId,
            cloudOrigin: link.cloudOrigin,
            appOrigin: link.appOrigin,
            daemonTokenHash,
            meshId: link.meshId,
            meshSecret: link.meshSecret,
            passkeys: this.listPinnedPasskeys().map(({ id, publicKeyCose, algorithm, name, signCount }) => ({ id, publicKeyCose, algorithm, name, signCount })),
        };
    }

    /**
     * Links this computer with a paired peer's link. Paired computers already
     * trust each other fully, so this pins the passkeys the peer pinned; the
     * daemon token is the one this computer made for itself, never one from
     * the peer or Cloud. A sign-in under way here goes on: it links with the
     * same token.
     */
    async adoptPeerLink(ownComputerId: string, peerLink: PeerCloudLink): Promise<CloudLinkRecord> {
        const token = this.state.pendingToken;
        if (this.state.link) throw new Error("Computer is already linked");
        if (!token || peerLink.daemonTokenHash !== tokenHash(token)) throw new Error("This link answers an older join");
        if (peerLink.computerId !== ownComputerId) throw new Error("This link is for another computer");
        if (!peerLink.accountId || !peerLink.meshId || !isKey(peerLink.meshSecret) || !peerLink.passkeys.length) {
            throw new Error("Invalid Cloud link");
        }
        const pinned: Record<string, PinnedPasskey> = {};
        for (const key of peerLink.passkeys) {
            const validated = await this.validatePasskeyInput(key);
            if (!Number.isSafeInteger(key.signCount) || key.signCount < 0) throw new Error("Invalid passkey sign count");
            pinned[validated.id] = { ...validated, signCount: key.signCount };
        }
        // unlinking or linking meanwhile drops or takes the pending token
        if (this.state.link || this.state.pendingToken !== token) throw new Error("Link superseded");
        const link: CloudLinkRecord = {
            computerId: ownComputerId,
            accountId: peerLink.accountId,
            cloudOrigin: webOrigin(peerLink.cloudOrigin),
            appOrigin: webOrigin(peerLink.appOrigin),
            daemonToken: token,
            meshId: peerLink.meshId,
            meshSecret: peerLink.meshSecret,
            linkedAt: Date.now(),
        };
        this.commit({ ...withoutPendingToken(this.state), peerKeys: {}, link, pinnedPasskeys: pinned });
        this.pinChallenge = undefined;
        return { ...link };
    }

    async pinPasskeyWithAssertion(authorizingAssertion: WebAuthnAssertionPayload): Promise<PinnedPasskey> {
        const proof = this.pinChallenge;
        this.pinChallenge = undefined;
        const link = this.state.link;
        if (!link || !proof || proof.expiresAt <= Date.now()) throw new Error("Missing or expired pin challenge");
        if (!authorizingAssertion?.id) throw new Error("Missing passkey assertion");
        const authorizer = this.getPinnedPasskey(authorizingAssertion.id);
        if (!authorizer) throw new Error("Authorizing passkey is not pinned on this computer");
        const verified = await verifyProof(link.appOrigin, proof.challenge, authorizer, authorizingAssertion);
        const validated = await this.validatePasskeyInput(proof.passkey);
        if (this.state.link !== link || this.getPinnedPasskey(authorizer.id)?.signCount !== authorizer.signCount ||
            proof.expiresAt <= Date.now()) throw new Error("Passkey authorization expired");
        if (this.getPinnedPasskey(validated.id)) throw new Error("Passkey is already pinned");
        const pinned = this.state.pinnedPasskeys;
        this.commit({
            ...this.state,
            pinnedPasskeys: {
                ...pinned,
                [authorizer.id]: { ...pinned[authorizer.id], signCount: Math.max(authorizer.signCount, verified.signCount) },
                [validated.id]: validated,
            },
        });
        return { ...validated };
    }

    /** Removes a pinned passkey locally; refuses removing the last one while linked. */
    unpinPasskeyLocal(passkeyId: string): void {
        if (!this.state.pinnedPasskeys[passkeyId]) return;
        const remaining = Object.keys(this.state.pinnedPasskeys).length - 1;
        if (this.state.link && remaining < 1) {
            throw new Error("Cannot unpin the last passkey while linked to Paperboard Cloud");
        }
        const pinnedPasskeys = { ...this.state.pinnedPasskeys };
        delete pinnedPasskeys[passkeyId];
        this.commit({ ...this.state, pinnedPasskeys });
    }

    /** Advances a pinned passkey's signCount after a verified WebAuthn assertion. */
    recordPasskeySignCount(passkeyId: string, signCount: number): void {
        const existing = this.state.pinnedPasskeys[passkeyId];
        if (!existing) return;
        if (signCount > existing.signCount) {
            this.commit({ ...this.state, pinnedPasskeys: { ...this.state.pinnedPasskeys, [passkeyId]: { ...existing, signCount } } });
        }
    }

    /**
     * Unlinks this computer from Cloud and clears pinned passkeys (keeps
     * identity key). Its daemon token goes too: it links next with a new one.
     */
    unlinkLocal(): void {
        this.commit({ ...withoutPendingToken(this.state), peerKeys: {}, link: null, pinnedPasskeys: {} });
        this.linkGeneration++;
        this.linkChallenge = undefined;
        this.pinChallenge = undefined;
    }
}

function withoutPendingToken(state: CloudTrustState): CloudTrustState {
    const next = { ...state };
    delete next.pendingToken;
    return next;
}

/** as Cloud hashes a daemon token: base64url SHA-256 of its text */
function tokenHash(token: string): string {
    return base64UrlEncode(createHash("sha256").update(token).digest());
}

function freshChallenge(ttlMs = 120_000) {
    return { challenge: base64UrlEncode(randomBytes(32)), expiresAt: Date.now() + ttlMs };
}

function webOrigin(raw: string): string {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Invalid Cloud link");
    return url.origin;
}

/** Where the account's passkeys sign: Cloud's web app, whose host is their relying party. */
export function passkeySite(appOrigin: string): { expectedRpId: string; expectedOrigins: string[] } {
    const app = new URL(appOrigin);
    return { expectedRpId: app.hostname, expectedOrigins: [app.origin] };
}

function verifyProof(appOrigin: string, challenge: string, key: PinnedPasskey, assertion: WebAuthnAssertionPayload) {
    if (assertion?.type !== "public-key" || assertion.id !== key.id || assertion.rawId !== key.id) {
        throw new Error("Passkey credential does not match the assertion");
    }
    return verifyWebAuthnAssertion({
        payload: assertion,
        publicKeyCose: key.publicKeyCose,
        expectedChallenge: challenge,
        ...passkeySite(appOrigin),
        previousSignCount: key.signCount,
        requireUserVerification: true,
    });
}
