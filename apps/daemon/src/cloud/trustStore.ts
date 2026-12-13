// Daemon-local Cloud trust boundary & pinned passkey store.
//
// Security invariant ("can't", not "won't"):
//   The computer is the sole judge of who may access it. Cloud NEVER mints,
//   overrides, or pushes computer trust. Initial linking pins the owner's
//   passkey public key(s) locally while the user is present; adding any
//   additional passkey requires either explicit local authorization on this
//   machine or a valid WebAuthn assertion from an already-pinned passkey.

import * as fs from "fs";
import * as path from "path";
import { randomBytes } from "crypto";
import {
    base64UrlDecode,
    base64UrlEncode,
    importCosePublicKey,
    verifyWebAuthnAssertion,
    type WebAuthnAssertionPayload,
} from "@mileniumhq/paperapi/cloud";
import { isRecord, readStateFileSync, writeJsonAtomicSync } from "../core/storage";
import { ensurePrivateDir } from "../core/paths";

export const CLOUD_TRUST_FILE = "cloud_trust.json";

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
    signCount?: number;
    name: string;
}

export interface CloudLinkRecord {
    computerId: string;
    accountId: string;
    cloudOrigin: string;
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
    if (!isRecord(v.pinnedPasskeys)) return false;
    for (const [k, entry] of Object.entries(v.pinnedPasskeys)) {
        if (!isPinnedPasskey(entry) || entry.id !== k) return false;
    }
    return true;
}

export class CloudTrustStore {
    private readonly filePath: string;
    private state: CloudTrustState;
    private cachedIdentity: DaemonIdentityKeyPair | null = null;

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
        };
    }

    private save(): void {
        ensurePrivateDir(path.dirname(this.filePath));
        writeJsonAtomicSync(this.filePath, this.state, { mode: 0o600 });
        if (process.platform !== "win32") {
            try {
                fs.chmodSync(this.filePath, 0o600);
            } catch {
                // quiet: best-effort permission tightening on non-POSIX filesystems
            }
        }
    }

    /** Ensures the daemon has a persistent Ed25519 identity keypair and returns it. */
    async getIdentityKeyPair(): Promise<DaemonIdentityKeyPair> {
        if (this.cachedIdentity) return this.cachedIdentity;

        if (!this.state.identityKey) {
            const pair = (await globalThis.crypto.subtle.generateKey({ name: "Ed25519" }, true, [
                "sign",
                "verify",
            ])) as CryptoKeyPair;
            const pubRaw = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
            const privPkcs8 = new Uint8Array(
                await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey),
            );
            this.state.identityKey = {
                publicKey: base64UrlEncode(pubRaw),
                privateKeyPkcs8: base64UrlEncode(privPkcs8),
            };
            this.save();
            const copy = new Uint8Array(new ArrayBuffer(pubRaw.length));
            copy.set(pubRaw);
            const created: DaemonIdentityKeyPair = {
                publicKeyRaw: copy,
                publicKeyBase64Url: this.state.identityKey.publicKey,
                privateKey: pair.privateKey,
            };
            this.cachedIdentity = created;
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
        this.cachedIdentity = loaded;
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
        const found = this.state.pinnedPasskeys[id];
        return found ? { ...found } : undefined;
    }

    getPinnedPasskeyIds(): string[] {
        return Object.keys(this.state.pinnedPasskeys);
    }

    getMeshSecretBytes(): Uint8Array<ArrayBuffer> {
        if (!this.state.link) {
            throw new Error("Computer is not linked to Paperboard Cloud");
        }
        return base64UrlDecode(this.state.link.meshSecret);
    }

    private async validatePasskeyInput(input: PinnedPasskeyInput): Promise<PinnedPasskey> {
        if (!input.id || typeof input.id !== "string") {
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
            signCount: input.signCount ?? 0,
            name: input.name || "Passkey",
            pinnedAt: Date.now(),
        };
    }

    /**
     * Links this computer to a Paperboard Cloud account with the user physically present,
     * pinning the initial passkey public key(s) locally.
     */
    async linkLocal(opts: {
        computerId: string;
        accountId: string;
        cloudOrigin: string;
        daemonToken: string;
        meshId: string;
        meshSecret?: string;
        initialPasskeys: PinnedPasskeyInput[];
    }): Promise<CloudLinkRecord> {
        if (!opts.initialPasskeys.length) {
            throw new Error("Linking requires at least one passkey public key to pin locally");
        }
        await this.getIdentityKeyPair();

        const pinned: Record<string, PinnedPasskey> = {};
        for (const pk of opts.initialPasskeys) {
            const validated = await this.validatePasskeyInput(pk);
            pinned[validated.id] = validated;
        }

        const meshSecret =
            opts.meshSecret && opts.meshSecret.length > 0
                ? opts.meshSecret
                : base64UrlEncode(randomBytes(32));

        const link: CloudLinkRecord = {
            computerId: opts.computerId,
            accountId: opts.accountId,
            cloudOrigin: new URL(opts.cloudOrigin).origin,
            daemonToken: opts.daemonToken,
            meshId: opts.meshId,
            meshSecret,
            linkedAt: Date.now(),
        };

        this.state.link = link;
        this.state.pinnedPasskeys = pinned;
        this.save();
        return { ...link };
    }

    /** Explicitly pins an additional passkey while the user is present on this machine. */
    async pinPasskeyLocal(input: PinnedPasskeyInput): Promise<PinnedPasskey> {
        const validated = await this.validatePasskeyInput(input);
        this.state.pinnedPasskeys[validated.id] = validated;
        this.save();
        return { ...validated };
    }

    /**
     * Remotely pins a new passkey ONLY if authorized by a valid WebAuthn assertion
     * from an already-pinned passkey on this computer. Cloud cannot bypass this.
     */
    async pinPasskeyWithAssertion(opts: {
        newPasskey: PinnedPasskeyInput;
        authorizingAssertion: WebAuthnAssertionPayload;
        expectedChallenge: string;
        expectedRpId: string;
        expectedOrigins: string[];
    }): Promise<PinnedPasskey> {
        const authorizer = this.state.pinnedPasskeys[opts.authorizingAssertion.id];
        if (!authorizer) {
            throw new Error("Authorizing passkey is not pinned on this computer");
        }
        const verified = await verifyWebAuthnAssertion({
            payload: opts.authorizingAssertion,
            publicKeyCose: authorizer.publicKeyCose,
            expectedChallenge: opts.expectedChallenge,
            expectedRpId: opts.expectedRpId,
            expectedOrigins: opts.expectedOrigins,
            previousSignCount: authorizer.signCount,
            requireUserVerification: true,
        });
        const validated = await this.validatePasskeyInput(opts.newPasskey);
        if (verified.signCount > authorizer.signCount) {
            this.state.pinnedPasskeys[authorizer.id] = {
                ...authorizer,
                signCount: verified.signCount,
            };
        }
        this.state.pinnedPasskeys[validated.id] = validated;
        this.save();
        return { ...validated };
    }

    /** Removes a pinned passkey locally; refuses removing the last one while linked. */
    unpinPasskeyLocal(passkeyId: string): void {
        if (!this.state.pinnedPasskeys[passkeyId]) return;
        const remaining = Object.keys(this.state.pinnedPasskeys).length - 1;
        if (this.state.link && remaining < 1) {
            throw new Error("Cannot unpin the last passkey while linked to Paperboard Cloud");
        }
        delete this.state.pinnedPasskeys[passkeyId];
        this.save();
    }

    /** Advances a pinned passkey's signCount after a verified WebAuthn assertion. */
    recordPasskeySignCount(passkeyId: string, signCount: number): void {
        const existing = this.state.pinnedPasskeys[passkeyId];
        if (!existing) return;
        if (signCount > existing.signCount) {
            this.state.pinnedPasskeys[passkeyId] = { ...existing, signCount };
            this.save();
        }
    }

    /** Unlinks this computer from Cloud and clears pinned passkeys (keeps identity key). */
    unlinkLocal(): void {
        this.state.link = null;
        this.state.pinnedPasskeys = {};
        this.save();
    }
}
