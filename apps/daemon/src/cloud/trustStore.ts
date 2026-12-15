// Daemon-local Cloud trust boundary & pinned passkey store.
//
// Security invariant ("can't", not "won't"):
//   The computer is the sole judge of who may access it. Cloud NEVER mints,
//   overrides, or pushes computer trust. Signing in pins the owner's verified
//   passkey; adding another requires an assertion from a pinned key. Paired
//   computers already trust each other fully, so they share one link and its
//   passkeys through their own list (peers/cloudLine.ts), never through Cloud.

import { createHash, randomBytes } from "crypto";
import * as fs from "fs";
import * as path from "path";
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
import type { CloudLine, CloudPasskey } from "../peers/cloudLine";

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

interface StoredLink {
    computerId: string;
    accountId: string;
    cloudOrigin: string;
    /** Origin of Cloud's web app, whose host is the passkeys' relying party. */
    appOrigin: string;
    meshId: string;
    /** Base64url-encoded 32-byte symmetric mesh secret (never sent to Cloud). */
    meshSecret: string;
    linkedAt: number;
}

export interface CloudLinkRecord extends StoredLink {
    /** what this computer signs in to Cloud with; Cloud holds only its hash */
    daemonToken: string;
}

interface StoredIdentityKey {
    /** Base64url raw 32-byte Ed25519 public key. */
    publicKey: string;
    /** Base64url PKCS#8 Ed25519 private key. */
    privateKeyPkcs8: string;
}

interface CloudTrustState {
    version: 2;
    identityKey: StoredIdentityKey | null;
    /** The one daemon token this computer has, made here so only its hash ever leaves. */
    daemonToken: string | null;
    /** The mesh's link, as this computer took it from the shared list. */
    link: StoredLink | null;
    pinnedPasskeys: Record<string, PinnedPasskey>;
    /** Highest mesh fact version this computer published, so a clock set back can't reuse one. */
    meshVersion?: number;
}

export interface DaemonIdentityKeyPair {
    publicKeyRaw: Uint8Array<ArrayBuffer>;
    publicKeyBase64Url: string;
    privateKey: CryptoKey;
}

const EMPTY_STATE: CloudTrustState = {
    version: 2,
    identityKey: null,
    daemonToken: null,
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

function isStoredLink(v: unknown): v is StoredLink {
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
        typeof v.meshId === "string" &&
        v.meshId.length > 0 &&
        isKey(v.meshSecret) &&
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
    if (!isRecord(v) || v.version !== 2) return false;
    if (v.identityKey !== null && !isStoredIdentityKey(v.identityKey)) return false;
    if (v.daemonToken !== null && (typeof v.daemonToken !== "string" || !v.daemonToken)) return false;
    if (v.link !== null && !isStoredLink(v.link)) return false;
    if (v.meshVersion !== undefined && (typeof v.meshVersion !== "number" || !Number.isSafeInteger(v.meshVersion))) {
        return false;
    }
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
            version: 2,
            identityKey: loaded.identityKey ? { ...loaded.identityKey } : null,
            daemonToken: loaded.daemonToken,
            link: loaded.link ? { ...loaded.link } : null,
            pinnedPasskeys: { ...loaded.pinnedPasskeys },
            ...(loaded.meshVersion !== undefined ? { meshVersion: loaded.meshVersion } : {}),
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
     * The one daemon token this computer has. Cloud only ever gets its hash:
     * the computer signing in sends it, and a linked peer lists the computer
     * with the hash its own line says.
     */
    private ownToken(): string {
        if (this.state.daemonToken) return this.state.daemonToken;
        const made = base64UrlEncode(randomBytes(32));
        this.commit({ ...this.state, daemonToken: made });
        return made;
    }

    daemonTokenHash(): string {
        return tokenHash(this.ownToken());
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
        const { link, daemonToken } = this.state;
        return link && daemonToken ? { ...link, daemonToken } : null;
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
        const daemonTokenHash = this.daemonTokenHash();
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

    /**
     * Checks that the owner's passkey signed this computer's link challenge
     * inside Cloud's approval of the sign-in, and that the token Cloud was
     * given is still this computer's. Nothing is linked yet: that is the
     * mesh's link, which every paired computer takes (CloudMeshLink).
     */
    async verifyLinkProof(opts: {
        appOrigin: string;
        passkey: PinnedPasskeyInput;
        assertion: WebAuthnAssertionPayload;
        /** Cloud's nonce for the sign-in approval the passkey signed along with this computer's challenge */
        approvalNonce: string;
    }): Promise<{ passkey: CloudPasskey; signCount: number }> {
        const proof = this.linkChallenge;
        this.linkChallenge = undefined;
        if (!proof || proof.expiresAt <= Date.now()) throw new Error("Missing or expired link challenge");
        if (!opts.approvalNonce) throw new Error("Invalid Cloud link");
        const passkey = await this.validatePasskeyInput(opts.passkey);
        const signed = await deviceApprovalChallenge(opts.approvalNonce, proof.challenge);
        const verified = await verifyProof(webOrigin(opts.appOrigin), signed, passkey, opts.assertion);
        if (proof.expiresAt <= Date.now() || this.daemonTokenHash() !== proof.daemonTokenHash) {
            throw new Error("Link challenge superseded or expired");
        }
        const { id, publicKeyCose, algorithm, name } = passkey;
        return { passkey: { id, publicKeyCose, algorithm, name }, signCount: verified.signCount };
    }

    /**
     * Takes the mesh's link, which lists this computer with its own token.
     * The passkeys are the ones the mesh pinned; a passkey known here keeps
     * the sign count it reached. Whether anything changed.
     */
    async adopt(computerId: string, mesh: CloudLine): Promise<boolean> {
        const token = this.state.daemonToken;
        if (!token || mesh.computers[computerId] !== tokenHash(token)) throw new Error("The mesh's link doesn't list this computer");
        const pinned: Record<string, PinnedPasskey> = {};
        for (const key of mesh.passkeys) {
            const known = this.state.pinnedPasskeys[key.id];
            pinned[key.id] = known?.publicKeyCose === key.publicKeyCose ? known : await this.validatePasskeyInput(key);
        }
        const before = this.state.link;
        const same = before?.accountId === mesh.accountId && before.cloudOrigin === mesh.cloudOrigin && before.meshId === mesh.meshId;
        const link: StoredLink = {
            computerId,
            accountId: mesh.accountId,
            cloudOrigin: webOrigin(mesh.cloudOrigin),
            appOrigin: webOrigin(mesh.appOrigin),
            meshId: mesh.meshId,
            meshSecret: mesh.meshSecret,
            linkedAt: same ? before.linkedAt : Date.now(),
        };
        const keys = (passkeys: Record<string, PinnedPasskey>) => Object.values(passkeys).map((key) => `${key.id} ${key.publicKeyCose}`).sort().join("\n");
        const sameLink = before !== null && (Object.keys(link) as (keyof StoredLink)[]).every((field) => link[field] === before[field]);
        if (sameLink && keys(pinned) === keys(this.state.pinnedPasskeys)) return false;
        // unlinked or linked anew meanwhile
        if (this.state.daemonToken !== token || this.state.link !== before) throw new Error("Link superseded");
        if (before?.meshSecret !== link.meshSecret) this.pinChallenge = undefined;
        this.commit({ ...this.state, link, pinnedPasskeys: pinned });
        return true;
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

    /** Advances a pinned passkey's signCount after a verified WebAuthn assertion. */
    recordPasskeySignCount(passkeyId: string, signCount: number): void {
        const existing = this.state.pinnedPasskeys[passkeyId];
        if (!existing) return;
        if (signCount > existing.signCount) {
            this.commit({ ...this.state, pinnedPasskeys: { ...this.state.pinnedPasskeys, [passkeyId]: { ...existing, signCount } } });
        }
    }

    /**
     * Unlinks this computer and clears its pinned passkeys. It keeps its
     * identity key and daemon token, which it links with again.
     */
    clear(): void {
        if (!this.state.link && Object.keys(this.state.pinnedPasskeys).length === 0) return;
        this.commit({ ...this.state, link: null, pinnedPasskeys: {} });
        this.pinChallenge = undefined;
    }
}

/** as Cloud hashes a daemon token: base64url SHA-256 of its text */
export function tokenHash(token: string): string {
    return base64UrlEncode(createHash("sha256").update(token).digest());
}

function freshChallenge(ttlMs = 120_000) {
    return { challenge: base64UrlEncode(randomBytes(32)), expiresAt: Date.now() + ttlMs };
}

export function webOrigin(raw: string): string {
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
