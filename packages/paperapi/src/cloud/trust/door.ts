// The signing door: the one place that makes or checks a passkey touch or a
// signature over anything that crosses Cloud. Every challenge is built here
// from a typed purpose and its context, so a touch for one purpose can never
// be replayed as another, and nothing here signs bytes a caller hands in.
// Whatever a check here accepts comes out `Verified`, which nothing outside
// this file can make; trust only ever changes from a `Verified` value.
// scripts/gate/check-trust-door.ts keeps raw signing primitives out of the rest of the repo.
import type { CloudSensitiveAction, WebAuthnAssertionPayload, WebAuthnRegistrationPayload } from "../types";
import {
    base64UrlDecode,
    base64UrlEncode,
    decodeCbor,
    verifyWebAuthnAssertion,
    verifyWebAuthnRegistration,
    type VerifiedRegistration,
} from "../webauthn";
import { canonBytes, canonDigest, canonDigestB64 } from "./canon";
import { CloudContractError, decode, type Untrusted } from "./codec";
import {
    type Controller,
    type Endorsement,
    id as idCodec,
    type LinkAnswer,
    linkAnswer as linkAnswerCodec,
    type LinkPart,
    type LinkRecord,
    linkRecord as linkRecordCodec,
    listedComputer as listedComputerCodec,
    MCP_GRANT_MAX_MS,
    type McpGrant,
    meshInfo as meshInfoCodec,
    reportedPasskeys as reportedPasskeysCodec,
    type SignedLinkRecord,
    signedLinkRecord as signedLinkRecordCodec,
    type SignedMcpGrant,
    signedMcpGrant as signedMcpGrantCodec,
    webAuthnAssertion as webAuthnAssertionCodec,
} from "./contract";

// ---------------------------------------------------------------------------
// Verified: proof that a check in this file passed
// ---------------------------------------------------------------------------

export type VerifiedKind = "passkey" | "registration" | "link_approval" | "link_record" | "session" | "computer" | "mcp_grant";

let mint: <K extends VerifiedKind, T>(kind: K, value: T) => Verified<K, T>;

function deepFreeze<T>(value: T): T {
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}

/**
 * A value one of this file's checks accepted. Its constructor is private and
 * its fields are #private, so no object literal, JSON or Cloud answer is one;
 * only this file mints them.
 */
export class Verified<K extends VerifiedKind, T> {
    readonly #kind: K;
    readonly #value: T;
    private constructor(kind: K, value: T) {
        this.#kind = kind;
        this.#value = deepFreeze(structuredClone(value));
    }
    get kind(): K {
        return this.#kind;
    }
    get value(): T {
        return this.#value;
    }
    /** the value of a real `Verified` of this kind, or a throw: what trust mutators call first */
    static expect<K extends VerifiedKind, T>(proof: Verified<K, T>, kind: K): T {
        if (typeof proof !== "object" || proof === null || !(#kind in proof) || proof.#kind !== kind) {
            throw new CloudContractError("bad_proof", kind, "not a verified proof");
        }
        return proof.#value;
    }
    static {
        mint = (kind, value) => new Verified(kind, value);
    }
}

export type VerifiedPasskey = Verified<"passkey", { credentialId: string; signCount: number; userVerified: boolean; backedUp: boolean }>;
export type VerifiedRegistrationProof = Verified<"registration", VerifiedRegistration>;
/** the passkey a link touch pinned, and the mesh it certified */
export type VerifiedLinkApproval = Verified<"link_approval", { controller: Controller; meshId: string; endorsement: Endorsement }>;
export type VerifiedLinkRecord = Verified<"link_record", SignedLinkRecord>;
/** a remote session's touch by one of this computer's controllers */
export type VerifiedSession = Verified<"session", { credentialId: string; sessionDigest: string }>;
/** the computer a browser reached is in a mesh its owner's passkey endorsed */
export type VerifiedComputer = Verified<"computer", { computerId: string; daemonKey: string; meshId: string; controller: Controller }>;
export type VerifiedMcpGrant = Verified<"mcp_grant", { grant: McpGrant; credentialId: string }>;

// ---------------------------------------------------------------------------
// Purposes: every challenge a passkey ever signs
// ---------------------------------------------------------------------------

/** a remote session's handshake; every field is base64url */
export interface SessionTranscript {
    computerId: string;
    daemonKey: string;
    daemonNonce: string;
    clientX25519: string;
    clientMlKem: string;
    daemonX25519: string;
    mlKemCiphertext: string;
}

export type Purpose =
    | { kind: "account"; nonce: string }
    | { kind: "register"; nonce: string }
    | { kind: "reauth"; nonce: string; action: CloudSensitiveAction }
    | { kind: "device"; approvalId: string; nonce: string; secretHash: string }
    | { kind: "link"; approvalId: string; nonce: string; secretHash: string; meshId: string }
    | { kind: "session"; transcript: SessionTranscript }
    | { kind: "mcp_grant"; grant: McpGrant };

/** H(SESSION_TAG, transcript): the session's one name, HKDF salt included */
export function sessionDigest(t: SessionTranscript): Promise<Uint8Array<ArrayBuffer>> {
    return canonDigest("pb-session-v1", [t.computerId, t.daemonKey, t.daemonNonce, t.clientX25519, t.clientMlKem, t.daemonX25519, t.mlKemCiphertext]);
}

/** the base64url challenge a passkey signs for `purpose`; verifiers recompute it */
export async function purposeChallenge(purpose: Purpose): Promise<string> {
    switch (purpose.kind) {
        case "account":
            return canonDigestB64("pb-account-v1", [purpose.nonce]);
        case "register":
            return canonDigestB64("pb-register-v1", [purpose.nonce]);
        case "reauth":
            return canonDigestB64("pb-reauth-v1", [purpose.nonce, purpose.action]);
        case "device":
            return canonDigestB64("pb-device-v1", [purpose.approvalId, purpose.nonce, purpose.secretHash]);
        case "link":
            return canonDigestB64("pb-link-v1", [purpose.approvalId, purpose.nonce, purpose.secretHash, purpose.meshId]);
        case "session":
            return canonDigestB64("pb-session-client-v1", [base64UrlEncode(await sessionDigest(purpose.transcript))]);
        case "mcp_grant": {
            const g = purpose.grant;
            return canonDigestB64("pb-mcp-grant-v1", [g.grantId, g.meshId, g.computerId, g.clientName, g.scopes, g.expiresAt]);
        }
    }
}

/** which site a passkey belongs to: the app's host, and the origins its pages run on */
export interface RelyingParty {
    rpId: string;
    origins: string[];
}

// ---------------------------------------------------------------------------
// Passkey keys a computer may pin
// ---------------------------------------------------------------------------

// Ed25519 points of small order (any sign bit): a signature by one can verify for many messages
const SMALL_ORDER = [
    "0000000000000000000000000000000000000000000000000000000000000000",
    "0100000000000000000000000000000000000000000000000000000000000000",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
];

function hex(bytes: Uint8Array): string {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** refuses an Ed25519 key of small order or with a y coordinate past the field */
function checkEd25519Key(raw: Uint8Array, path: string): void {
    if (raw.length !== 32) throw new CloudContractError("malformed", path, "not an Ed25519 key");
    const masked = Uint8Array.from(raw);
    masked[31]! &= 0x7f;
    // y >= p = 2^255 - 19 is a second spelling of a smaller y
    const yPastField = masked[31] === 0x7f && masked.subarray(1, 31).every((b) => b === 0xff) && masked[0]! >= 0xed;
    if (yPastField || SMALL_ORDER.includes(hex(masked))) throw new CloudContractError("unsupported_algorithm", path, "weak Ed25519 key");
}

/**
 * A passkey key a computer may trust: ES256 or Ed25519 only. Anyone can fit an
 * RS256 key to a signature they've seen, so Cloud could pass one off as yours.
 */
function checkPinnable(publicKeyCose: string, path: string): void {
    const { value } = decodeCbor(base64UrlDecode(publicKeyCose));
    if (!(value instanceof Map)) throw new CloudContractError("malformed", path, "not a COSE key");
    const kty = value.get(1);
    const alg = value.get(3);
    if (kty === 2 && alg === -7 && value.get(-1) === 1) return;
    if (kty === 1 && alg === -8 && value.get(-1) === 6) {
        const x = value.get(-2);
        if (!(x instanceof Uint8Array)) throw new CloudContractError("malformed", path, "not an Ed25519 key");
        checkEd25519Key(x, path);
        return;
    }
    throw new CloudContractError("unsupported_algorithm", path, "only ES256 and Ed25519 passkeys can be trusted");
}

async function checkAssertion(opts: {
    purpose: Purpose;
    assertion: WebAuthnAssertionPayload;
    publicKeyCose: string;
    rp: RelyingParty;
    previousSignCount?: number;
    path: string;
}) {
    try {
        return await verifyWebAuthnAssertion({
            payload: opts.assertion,
            publicKeyCose: opts.publicKeyCose,
            expectedChallenge: await purposeChallenge(opts.purpose),
            expectedRpId: opts.rp.rpId,
            expectedOrigins: opts.rp.origins,
            previousSignCount: opts.previousSignCount,
        });
    } catch (err) {
        throw new CloudContractError("bad_signature", opts.path, err instanceof Error ? err.message : String(err));
    }
}

// ---------------------------------------------------------------------------
// Cloud's own checks: sign-in, reauth, registration (any algorithm Cloud took)
// ---------------------------------------------------------------------------

/** checks an account touch for `purpose` against a stored key; what Cloud calls */
export async function verifyPasskey(opts: {
    purpose: Purpose;
    assertion: Untrusted;
    publicKeyCose: string;
    rp: RelyingParty;
    previousSignCount?: number;
}): Promise<VerifiedPasskey> {
    const assertion = decode(webAuthnAssertionCodec, opts.assertion, "assertion");
    const result = await checkAssertion({ ...opts, assertion, path: "assertion" });
    return mint("passkey", { credentialId: assertion.rawId, ...result });
}

/** checks a new passkey; only keys a computer can pin are accepted */
export async function verifyRegistration(opts: { nonce: string; payload: WebAuthnRegistrationPayload; rp: RelyingParty }): Promise<VerifiedRegistrationProof> {
    let result: VerifiedRegistration;
    try {
        result = await verifyWebAuthnRegistration({
            payload: opts.payload,
            expectedChallenge: await purposeChallenge({ kind: "register", nonce: opts.nonce }),
            expectedRpId: opts.rp.rpId,
            expectedOrigins: opts.rp.origins,
        });
    } catch (err) {
        throw new CloudContractError("bad_signature", "registration", err instanceof Error ? err.message : String(err));
    }
    checkPinnable(result.publicKeyCose, "registration");
    return mint("registration", result);
}

// ---------------------------------------------------------------------------
// Passkeys in a browser
// ---------------------------------------------------------------------------

type AssertPurpose = Exclude<Purpose, { kind: "register" | "device" | "link" }>;

// WebAuthn's browser API, typed here so the door builds without the DOM library (daemon, Worker)
interface Credential {
    id: string;
    rawId: ArrayBuffer;
    response: {
        clientDataJSON: ArrayBuffer;
        authenticatorData?: ArrayBuffer;
        signature?: ArrayBuffer;
        userHandle?: ArrayBuffer | null;
        attestationObject?: ArrayBuffer;
        getTransports?: () => string[];
    };
}
interface Credentials {
    get(options: { publicKey: object }): Promise<Credential | null>;
    create(options: { publicKey: object }): Promise<Credential | null>;
}

function credentials(): Credentials {
    const found = (globalThis as { navigator?: { credentials?: Credentials } }).navigator?.credentials;
    if (!found) throw new CloudContractError("unsupported_algorithm", "navigator.credentials", "passkeys aren't available here");
    return found;
}

const encodeBuffer = (b: ArrayBuffer) => base64UrlEncode(new Uint8Array(b));

async function touch(purpose: Purpose, rpId: string, allow?: string[]): Promise<WebAuthnAssertionPayload> {
    const credential = (await credentials().get({
        publicKey: {
            challenge: base64UrlDecode(await purposeChallenge(purpose)),
            rpId,
            allowCredentials: allow?.map((credentialId) => ({ type: "public-key" as const, id: base64UrlDecode(credentialId) })),
            userVerification: "required",
        },
    }));
    const response = credential?.response;
    if (!credential || !response?.authenticatorData || !response.signature) throw new CloudContractError("malformed", "credential", "no passkey answered");
    return {
        id: credential.id,
        rawId: encodeBuffer(credential.rawId),
        type: "public-key",
        response: {
            clientDataJSON: encodeBuffer(response.clientDataJSON),
            authenticatorData: encodeBuffer(response.authenticatorData),
            signature: encodeBuffer(response.signature),
            userHandle: response.userHandle ? encodeBuffer(response.userHandle) : null,
        },
    };
}

/** one touch for `purpose`; `allow` limits which passkeys may answer */
export function passkeyAssert(purpose: AssertPurpose, opts: { rpId: string; allow?: string[] }): Promise<WebAuthnAssertionPayload> {
    return touch(purpose, opts.rpId, opts.allow);
}

/** makes a passkey (ES256 or Ed25519, so every computer can pin it) */
export async function passkeyCreate(opts: {
    nonce: string;
    rp: { id: string; name: string };
    user: { id: string; name: string; displayName: string };
    exclude: string[];
}): Promise<WebAuthnRegistrationPayload> {
    const credential = (await credentials().create({
        publicKey: {
            challenge: base64UrlDecode(await purposeChallenge({ kind: "register", nonce: opts.nonce })),
            rp: opts.rp,
            user: { ...opts.user, id: base64UrlDecode(opts.user.id) },
            pubKeyCredParams: [
                { type: "public-key", alg: -8 },
                { type: "public-key", alg: -7 },
            ],
            excludeCredentials: opts.exclude.map((credentialId) => ({ type: "public-key" as const, id: base64UrlDecode(credentialId) })),
            authenticatorSelection: { residentKey: "required", userVerification: "required" },
            attestation: "none",
        },
    }));
    const response = credential?.response;
    if (!credential || !response?.attestationObject) throw new CloudContractError("malformed", "credential", "no passkey was made");
    return {
        id: credential.id,
        rawId: encodeBuffer(credential.rawId),
        type: "public-key",
        response: {
            clientDataJSON: encodeBuffer(response.clientDataJSON),
            attestationObject: encodeBuffer(response.attestationObject),
            transports: response.getTransports?.(),
        },
    };
}

// ---------------------------------------------------------------------------
// The link root: a one-use secret S in the page URL's fragment
// ---------------------------------------------------------------------------

/** a device approval's local half. `secret` never goes to Cloud; only `secretHash` does */
export interface ApprovalSecret {
    secret: string;
    secretHash: string;
    /** the code both screens show, made from S so Cloud can't know it */
    userCode: string;
    /** the mesh a desktop links; null for the mobile app */
    meshId: string | null;
    /** what goes after `#` in the approval page's URL */
    fragment: string;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

async function approvalSecretFrom(secret: string, meshId: string | null): Promise<ApprovalSecret> {
    const secretHash = await canonDigestB64("pb-link-secret-v1", [secret]);
    const codeBytes = await canonDigest("pb-user-code-v1", [secret]);
    let bits = 0n;
    for (const b of codeBytes.subarray(0, 5)) bits = (bits << 8n) | BigInt(b);
    let code = "";
    for (let i = 7; i >= 0; i--) code += CROCKFORD[Number((bits >> BigInt(i * 5)) & 31n)];
    return {
        secret,
        secretHash,
        userCode: `${code.slice(0, 4)}-${code.slice(4)}`,
        meshId,
        fragment: meshId ? `pb1.${secret}.${meshId}` : `pb1.${secret}`,
    };
}

/** a fresh approval secret: the daemon makes one per link, the mobile app per sign-in */
export function createApprovalSecret(meshId: string | null): Promise<ApprovalSecret> {
    if (meshId !== null) decode(idCodec, meshId, "meshId");
    return approvalSecretFrom(base64UrlEncode(crypto.getRandomValues(new Uint8Array(32))), meshId);
}

/** reads the approval page's fragment (with or without its `#`) */
export function readApprovalFragment(fragment: string): Promise<ApprovalSecret> {
    const match = /^#?pb1\.([A-Za-z0-9_-]{43})(?:\.([A-Za-z0-9_-]{43}))?$/.exec(fragment);
    if (!match) throw new CloudContractError("malformed", "fragment", "not an approval link");
    const secret = decode(idCodec, match[1], "fragment.secret");
    const meshId = match[2] === undefined ? null : decode(idCodec, match[2], "fragment.meshId");
    return approvalSecretFrom(secret, meshId);
}

function proofFields(a: { approvalId: string; nonce: string; meshId: string; credentialId: string; publicKeyCose: string; assertion: WebAuthnAssertionPayload }) {
    return canonBytes("pb-link-proof-v1", [
        a.approvalId,
        a.nonce,
        a.meshId,
        a.credentialId,
        a.publicKeyCose,
        a.assertion.response.clientDataJSON,
        a.assertion.response.authenticatorData,
        a.assertion.response.signature,
    ]);
}

function hmacKey(secret: string): Promise<CryptoKey> {
    return crypto.subtle.importKey("raw", base64UrlDecode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/**
 * The approval page's one touch. The page checks Cloud's approval against its
 * own fragment first, then binds the touched passkey's key to S so a desktop's
 * daemon can tell Cloud didn't swap it. A mobile approval has no link part.
 */
export async function approveDevice(opts: {
    approval: ApprovalSecret;
    approvalId: string;
    /** Cloud's approval info for this id: its secretHash and meshId must match the fragment */
    info: { approvalId: string; nonce: string; secretHash: string; meshId: string | null };
    /** The account list, or a signed-out lookup for exactly the credential touched. */
    passkeys: Untrusted | ((credentialId: string) => Promise<Untrusted>);
    rp: RelyingParty;
}): Promise<{ assertion: WebAuthnAssertionPayload; link?: LinkPart }> {
    const { approval, info } = opts;
    if (info.approvalId !== opts.approvalId || info.secretHash !== approval.secretHash || info.meshId !== approval.meshId) {
        throw new CloudContractError("wrong_target", "approval", "this approval isn't the one the link was made for");
    }
    if (approval.meshId === null) {
        const assertion = await touch({ kind: "device", approvalId: info.approvalId, nonce: info.nonce, secretHash: approval.secretHash }, opts.rp.rpId);
        return { assertion };
    }
    const purpose: Purpose = { kind: "link", approvalId: info.approvalId, nonce: info.nonce, secretHash: approval.secretHash, meshId: approval.meshId };
    const assertion = await touch(purpose, opts.rp.rpId);
    const lookup = opts.passkeys;
    const passkeys = decode(reportedPasskeysCodec, typeof lookup === "function" ? await lookup(assertion.rawId) : lookup, "passkeys");
    if (typeof lookup === "function" && passkeys.length !== 1) throw new CloudContractError("wrong_target", "passkeys");
    const reported = passkeys.find((p) => p.credentialId === assertion.rawId);
    if (!reported) throw new CloudContractError("wrong_target", "passkeys", "Cloud doesn't list the passkey you used");
    checkPinnable(reported.publicKeyCose, "passkeys");
    await checkAssertion({ purpose, assertion, publicKeyCose: reported.publicKeyCose, rp: opts.rp, path: "passkeys" });
    const proof = new Uint8Array(
        await crypto.subtle.sign(
            "HMAC",
            await hmacKey(approval.secret),
            proofFields({ approvalId: info.approvalId, nonce: info.nonce, meshId: approval.meshId, credentialId: reported.credentialId, publicKeyCose: reported.publicKeyCose, assertion }),
        ),
    );
    return { assertion, link: { credentialId: reported.credentialId, publicKeyCose: reported.publicKeyCose, proof: base64UrlEncode(proof) } };
}

/**
 * The daemon's check of a link answer Cloud relayed: the proof under its own
 * S, a key it can pin, and the touch over its own challenge. Cloud can't make
 * the proof, so it can't put its own key in.
 */
export async function verifyLinkAnswer(opts: { approval: ApprovalSecret; answer: Untrusted; rp: RelyingParty }): Promise<VerifiedLinkApproval> {
    const { approval } = opts;
    if (approval.meshId === null) throw new CloudContractError("wrong_target", "approval", "a mobile approval links nothing");
    const answer: LinkAnswer = decode(linkAnswerCodec, opts.answer, "answer");
    const fields = { ...answer, meshId: approval.meshId };
    const proofOk = await crypto.subtle.verify("HMAC", await hmacKey(approval.secret), base64UrlDecode(answer.proof), proofFields(fields));
    if (!proofOk) throw new CloudContractError("bad_proof", "answer.proof");
    if (answer.assertion.rawId !== answer.credentialId) throw new CloudContractError("wrong_target", "answer.credentialId");
    checkPinnable(answer.publicKeyCose, "answer.publicKeyCose");
    const purpose: Purpose = { kind: "link", approvalId: answer.approvalId, nonce: answer.nonce, secretHash: approval.secretHash, meshId: approval.meshId };
    await checkAssertion({ purpose, assertion: answer.assertion, publicKeyCose: answer.publicKeyCose, rp: opts.rp, path: "answer.assertion" });
    return mint("link_approval", {
        controller: { credentialId: answer.credentialId, publicKeyCose: answer.publicKeyCose },
        meshId: approval.meshId,
        endorsement: {
            approvalId: answer.approvalId,
            nonce: answer.nonce,
            secretHash: approval.secretHash,
            meshId: approval.meshId,
            credentialId: answer.credentialId,
            assertion: answer.assertion,
        },
    });
}

// ---------------------------------------------------------------------------
// Ed25519 keys this side holds: the mesh key and the daemon's identity key
// ---------------------------------------------------------------------------

async function importEd25519Public(raw: string, path: string): Promise<CryptoKey> {
    const bytes = base64UrlDecode(raw);
    checkEd25519Key(bytes, path);
    return crypto.subtle.importKey("raw", bytes, { name: "Ed25519" }, false, ["verify"]);
}

async function ed25519Verify(publicKey: string, signature: string, message: Uint8Array<ArrayBuffer>, path: string): Promise<void> {
    const ok = await crypto.subtle.verify({ name: "Ed25519" }, await importEd25519Public(publicKey, path), base64UrlDecode(signature), message);
    if (!ok) throw new CloudContractError("bad_signature", path);
}

/** the mesh's id: a hash of its public key, so no one can pick or drift it */
export function meshIdOf(meshPublicKey: string): Promise<string> {
    return canonDigestB64("pb-mesh-id-v1", [meshPublicKey]);
}

/** a mesh's Ed25519 key: made on one computer, shared only over pairing */
export class MeshKey {
    readonly #privateKey: CryptoKey;
    private constructor(
        privateKey: CryptoKey,
        readonly publicKey: string,
        readonly meshId: string,
    ) {
        this.#privateKey = privateKey;
    }

    static async create(): Promise<MeshKey> {
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
        return MeshKey.#from(pair.privateKey, pair.publicKey);
    }

    /** the key a paired computer handed over (its `exportForPairing`) */
    static async fromPairing(pkcs8: string): Promise<MeshKey> {
        const privateKey = await crypto.subtle.importKey("pkcs8", base64UrlDecode(pkcs8), { name: "Ed25519" }, true, ["sign"]);
        // WebCrypto has no public-from-private for Ed25519; the JWK carries both
        const jwk = await crypto.subtle.exportKey("jwk", privateKey);
        if (!jwk.x) throw new CloudContractError("malformed", "meshKey", "no public half");
        const publicKey = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, { name: "Ed25519" }, true, ["verify"]);
        return MeshKey.#from(privateKey, publicKey);
    }

    static async #from(privateKey: CryptoKey, publicKey: CryptoKey): Promise<MeshKey> {
        const raw = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", publicKey)));
        return new MeshKey(privateKey, raw, await meshIdOf(raw));
    }

    /** the private key for the pairing channel and the local secrets store, nowhere else */
    async exportForPairing(): Promise<string> {
        return base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("pkcs8", this.#privateKey)));
    }

    async #sign(tag: string, fields: Parameters<typeof canonBytes>[1]): Promise<string> {
        return base64UrlEncode(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, this.#privateKey, canonBytes(tag, fields))));
    }

    /** certifies that `daemonKey` is computer `computerId` of this mesh */
    certifyMember(computerId: string, daemonKey: string): Promise<string> {
        return this.#sign("pb-member-v1", [this.meshId, computerId, daemonKey]);
    }

    /** signs a new link record; its epoch must be above every record this mesh has seen */
    async signLinkRecord(record: LinkRecord): Promise<SignedLinkRecord> {
        const checked = decode(linkRecordCodec, structuredClone(record), "record");
        if (checked.meshId !== this.meshId) throw new CloudContractError("wrong_target", "record.meshId");
        for (const c of checked.controllers) checkPinnable(c.publicKeyCose, "record.controllers");
        return { record: checked, signature: await this.#sign("pb-link-record-v1", linkRecordFields(checked)) };
    }
}

function linkRecordFields(r: LinkRecord) {
    return [
        r.meshId,
        r.epoch,
        r.linked ? "linked" : "unlinked",
        r.linked?.cloudOrigin ?? "",
        r.linked?.appOrigin ?? "",
        r.linked?.accountId ?? "",
        r.controllers.map((c) => `${c.credentialId}.${c.publicKeyCose}`),
    ];
}

/** checks a link record a peer sent against this mesh's public key */
export async function verifyLinkRecord(opts: { signed: Untrusted; meshPublicKey: string }): Promise<VerifiedLinkRecord> {
    const signed = decode(signedLinkRecordCodec, opts.signed, "linkRecord");
    if (signed.record.meshId !== (await meshIdOf(opts.meshPublicKey))) throw new CloudContractError("wrong_target", "linkRecord.meshId");
    for (const c of signed.record.controllers) checkPinnable(c.publicKeyCose, "linkRecord.controllers");
    await ed25519Verify(opts.meshPublicKey, signed.signature, canonBytes("pb-link-record-v1", linkRecordFields(signed.record)), "linkRecord.signature");
    return mint("link_record", signed);
}

/** the record a mesh keeps of two: the higher epoch, or on a tie the greater digest */
export async function newerLinkRecord(a: VerifiedLinkRecord, b: VerifiedLinkRecord): Promise<VerifiedLinkRecord> {
    const ra = Verified.expect(a, "link_record").record;
    const rb = Verified.expect(b, "link_record").record;
    if (ra.epoch !== rb.epoch) return ra.epoch > rb.epoch ? a : b;
    const da = hex(await canonDigest("pb-link-record-v1", linkRecordFields(ra)));
    const db = hex(await canonDigest("pb-link-record-v1", linkRecordFields(rb)));
    return da >= db ? a : b;
}

// ---------------------------------------------------------------------------
// Remote sessions
// ---------------------------------------------------------------------------

/** the daemon's half of a session: its identity key signs the session digest */
export async function signSessionHello(identityKey: CryptoKey, transcript: SessionTranscript): Promise<string> {
    const digest = base64UrlEncode(await sessionDigest(transcript));
    return base64UrlEncode(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, identityKey, canonBytes("pb-session-daemon-v1", [digest]))));
}

/** the daemon's check of a session touch: one of its own controllers signed this session */
export async function verifySessionTouch(opts: { transcript: SessionTranscript; assertion: Untrusted; controllers: readonly Controller[]; rp: RelyingParty }): Promise<VerifiedSession> {
    const assertion = decode(webAuthnAssertionCodec, opts.assertion, "assertion");
    const controller = opts.controllers.find((c) => c.credentialId === assertion.rawId);
    if (!controller) throw new CloudContractError("wrong_target", "assertion", "not a passkey this computer trusts");
    await checkAssertion({ purpose: { kind: "session", transcript: opts.transcript }, assertion, publicKeyCose: controller.publicKeyCose, rp: opts.rp, path: "assertion" });
    return mint("session", { credentialId: controller.credentialId, sessionDigest: base64UrlEncode(await sessionDigest(opts.transcript)) });
}

/**
 * The browser's check, after its own session touch and before it sends
 * anything else: the key Cloud says is its passkey made that touch, that
 * passkey endorsed this mesh, the mesh key certified this computer, and the
 * computer signed this session.
 */
export async function verifyComputer(opts: {
    transcript: SessionTranscript;
    helloSignature: string;
    /** the touch this browser just made for the session */
    assertion: WebAuthnAssertionPayload;
    /** the account's passkeys as Cloud lists them */
    passkeys: Untrusted;
    /** Cloud's mesh info and its listing of this computer */
    mesh: Untrusted;
    computer: Untrusted;
    rp: RelyingParty;
}): Promise<VerifiedComputer> {
    const { transcript } = opts;
    const passkey = decode(reportedPasskeysCodec, opts.passkeys, "passkeys").find((p) => p.credentialId === opts.assertion.rawId);
    if (!passkey) throw new CloudContractError("wrong_target", "passkeys", "Cloud doesn't list the passkey you used");
    checkPinnable(passkey.publicKeyCose, "passkeys");
    await checkAssertion({ purpose: { kind: "session", transcript }, assertion: opts.assertion, publicKeyCose: passkey.publicKeyCose, rp: opts.rp, path: "assertion" });

    const mesh = decode(meshInfoCodec, opts.mesh, "mesh");
    if (mesh.meshId !== (await meshIdOf(mesh.meshPublicKey))) throw new CloudContractError("wrong_target", "mesh.meshId");
    const endorsement = mesh.endorsements.find((e) => e.credentialId === passkey.credentialId && e.meshId === mesh.meshId);
    if (!endorsement) throw new CloudContractError("wrong_target", "mesh.endorsements", "your passkey never linked this computer");
    if (endorsement.assertion.rawId !== endorsement.credentialId) throw new CloudContractError("wrong_target", "mesh.endorsement.credentialId");
    await checkAssertion({
        purpose: { kind: "link", approvalId: endorsement.approvalId, nonce: endorsement.nonce, secretHash: endorsement.secretHash, meshId: mesh.meshId },
        assertion: endorsement.assertion,
        publicKeyCose: passkey.publicKeyCose,
        rp: opts.rp,
        path: "mesh.endorsement",
    });

    const computer = decode(listedComputerCodec, opts.computer, "computer");
    if (computer.meshId !== mesh.meshId || computer.computerId !== transcript.computerId || computer.identityPublicKey !== transcript.daemonKey) {
        throw new CloudContractError("wrong_target", "computer");
    }
    await ed25519Verify(mesh.meshPublicKey, computer.memberCert, canonBytes("pb-member-v1", [mesh.meshId, computer.computerId, computer.identityPublicKey]), "computer.memberCert");
    const digest = base64UrlEncode(await sessionDigest(transcript));
    await ed25519Verify(transcript.daemonKey, opts.helloSignature, canonBytes("pb-session-daemon-v1", [digest]), "helloSignature");
    return mint("computer", { computerId: computer.computerId, daemonKey: computer.identityPublicKey, meshId: mesh.meshId, controller: passkey });
}

// ---------------------------------------------------------------------------
// MCP grants
// ---------------------------------------------------------------------------

/** checks a grant against this computer's controllers, mesh and clock */
export async function verifyMcpGrant(opts: {
    signed: Untrusted;
    controllers: readonly Controller[];
    meshId: string;
    computerId: string;
    now: number;
    rp: RelyingParty;
}): Promise<VerifiedMcpGrant> {
    const signed: SignedMcpGrant = decode(signedMcpGrantCodec, opts.signed, "grant");
    const { grant } = signed;
    if (grant.meshId !== opts.meshId || grant.computerId !== opts.computerId) throw new CloudContractError("wrong_target", "grant", "a grant for another computer");
    if (grant.expiresAt <= opts.now) throw new CloudContractError("expired", "grant.expiresAt");
    if (grant.expiresAt > opts.now + MCP_GRANT_MAX_MS) throw new CloudContractError("malformed", "grant.expiresAt", "past the longest a grant may live");
    const controller = opts.controllers.find((c) => c.credentialId === signed.credentialId);
    if (!controller || signed.assertion.rawId !== signed.credentialId) throw new CloudContractError("wrong_target", "grant.credentialId", "not a passkey this computer trusts");
    await checkAssertion({ purpose: { kind: "mcp_grant", grant }, assertion: signed.assertion, publicKeyCose: controller.publicKeyCose, rp: opts.rp, path: "grant.assertion" });
    return mint("mcp_grant", { grant, credentialId: controller.credentialId });
}
