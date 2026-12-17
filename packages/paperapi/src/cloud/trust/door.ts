// The signing door: the one place that makes or checks a passkey touch or a
// signature over anything that crosses Cloud. Every challenge is built here
// from a typed purpose and its context, so a touch for one purpose can never
// be replayed as another, and nothing here signs bytes a caller hands in.
// Whatever a check here accepts comes out `Verified`, which nothing outside
// this file can make; trust only ever changes from a `Verified` value.
// scripts/gate/check-trust-door.ts keeps raw signing primitives out of the rest of the repo.
import type { CloudMeshFactEnvelope, CloudSensitiveAction, WebAuthnAssertionPayload, WebAuthnRegistrationPayload } from "../types";
import {
    base64UrlDecode,
    base64UrlEncode,
    concatBytes,
    decodeCbor,
    verifyWebAuthnAssertion,
    verifyWebAuthnRegistration,
    type VerifiedRegistration,
} from "../webauthn";
import { canonBytes, canonDigest, canonDigestB64 } from "./canon";
import { b64, b64_32, CloudContractError, decode, list, object, origin as originCodec, parseJson, type Untrusted, untrusted } from "./codec";
import {
    BROWSER_PASS_MS,
    type BrowserPass,
    browserPass as browserPassCodec,
    browserKey as browserKeyCodec,
    browserSignature as browserSignatureCodec,
    computerName,
    type Controller,
    type Endorsement,
    endorsement as endorsementCodec,
    id as idCodec,
    type LinkAnswer,
    linkAnswer as linkAnswerCodec,
    type LinkPart,
    type LinkRecord,
    linkRecord as linkRecordCodec,
    type ListedComputer,
    listedComputer as listedComputerCodec,
    MCP_GRANT_MAX_MS,
    MESH_FACTS_MAX_BYTES,
    MESH_PASSKEYS_MAX,
    MESH_LINEAGE_MAX,
    MESH_REMOVED_MAX,
    MESH_SEAL_MAX_BYTES,
    type McpGrant,
    type MeshInfo,
    meshInfo as meshInfoCodec,
    type RemovedPasskey,
    removedKey,
    type ReportedPasskey,
    reportedPasskeys as reportedPasskeysCodec,
    sealPublicKey as sealPublicKeyCodec,
    type SealedRotation,
    sealedRotation as sealedRotationCodec,
    type SignedLinkRecord,
    signedLinkRecord as signedLinkRecordCodec,
    type SignedMcpGrant,
    type TrustedPasskey,
    signedMcpGrant as signedMcpGrantCodec,
    webAuthnAssertion as webAuthnAssertionCodec,
} from "./contract";
import { ml_kem768, x25519Pair, x25519Shared } from "./hybrid";

// ---------------------------------------------------------------------------
// Verified: proof that a check in this file passed
// ---------------------------------------------------------------------------

export type VerifiedKind = "passkey" | "registration" | "link_approval" | "link_record" | "listing" | "session" | "computer" | "mcp_grant" | "mesh_facts";

// only this module holds it, so only this module can construct a Verified, even through a cast
const MINT_TOKEN: unique symbol = Symbol("verified-mint");
let mint: <K extends VerifiedKind, T>(kind: K, value: T) => Verified<K, T>;

function deepFreeze<T>(value: T): T {
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}

/**
 * A value one of this file's checks accepted. The constructor wants a token
 * only this module has and the fields are #private, so no object literal,
 * JSON, Cloud answer or `new (Verified as any)(…)` is one.
 */
export class Verified<K extends VerifiedKind, T> {
    readonly #kind: K;
    readonly #value: T;
    private constructor(token: typeof MINT_TOKEN, kind: K, value: T) {
        if (token !== MINT_TOKEN) throw new CloudContractError("bad_proof", kind, "only the signing door makes a verified proof");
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
        mint = (kind, value) => new Verified(MINT_TOKEN, kind, value);
    }
}

export type VerifiedPasskey = Verified<"passkey", { credentialId: string; signCount: number; userVerified: boolean; backedUp: boolean }>;
export type VerifiedRegistrationProof = Verified<"registration", VerifiedRegistration>;
/** the passkey a link touch pinned, the mesh it certified, and where this computer meant to link */
export type VerifiedLinkApproval = Verified<"link_approval", { controller: Controller; meshId: string; endorsement: Endorsement; target: { cloudOrigin: string; appOrigin: string } }>;
export type VerifiedLinkRecord = Verified<"link_record", SignedLinkRecord>;
/** a remote session opened by one of this computer's controllers: its touch, or a pass a touch got; `browserKey` is the key a touch asks a pass for */
export type VerifiedSession = Verified<"session", { credentialId: string; sessionDigest: string; browserKey: string | null }>;
/** a computer a browser may offer by name: its mesh's key certified its id, key and name, and no newer mesh in the listing replaced that mesh; `lineage` is what that mesh says it replaced */
export type VerifiedListing = Verified<"listing", { computer: ListedComputer; mesh: MeshInfo; lineage: readonly string[] }>;
/** the computer a browser reached is in a mesh its owner's passkey endorsed, and signed this session */
export type VerifiedComputer = Verified<"computer", { computerId: string; name: string; daemonKey: string; meshId: string; lineage: readonly string[]; credentialId: string; sessionDigest: string }>;
export type VerifiedMcpGrant = Verified<"mcp_grant", { grant: McpGrant; credentialId: string }>;
/** what a computer of mesh `meshId` sealed with the mesh secret and signed: who said it is checked, what it says is still for a codec to read */
export type VerifiedMeshFacts = Verified<"mesh_facts", { meshId: string; computerId: string; facts: Untrusted }>;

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
    | { kind: "session"; transcript: SessionTranscript; browserKey: string }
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
            return canonDigestB64("pb-session-client-v2", [base64UrlEncode(await sessionDigest(purpose.transcript)), purpose.browserKey]);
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

/**
 * What a page may ask a passkey to sign on its own. A session touch is only
 * ever made by `sessionTouch` (./session's handshake, over a transcript it
 * built itself), so no caller can hand in a transcript Cloud supplied.
 */
type AssertPurpose = Extract<Purpose, { kind: "account" | "reauth" | "mcp_grant" }>;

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
    const kind: string = purpose.kind;
    if (kind !== "account" && kind !== "reauth" && kind !== "mcp_grant") throw new CloudContractError("wrong_target", "purpose", "not a touch a page asks for on its own");
    return touch(purpose, opts.rpId, opts.allow);
}

/**
 * A session's touch, for ./session's client handshake only: it isn't exported
 * from the package (trust/index.ts), so only a transcript the handshake built
 * from its own fresh keys is ever signed, with the browser key it made for a
 * pass (`createBrowserKey`).
 */
export function sessionTouch(transcript: SessionTranscript, browserKey: string, opts: { rpId: string; allow: string[] }): Promise<WebAuthnAssertionPayload> {
    return touch({ kind: "session", transcript, browserKey }, opts.rpId, opts.allow);
}

// ---------------------------------------------------------------------------
// A browser's own key, for the pass a touch gets (BrowserPass)
// ---------------------------------------------------------------------------

/** a P-256 key this browser can sign with and never export, and its public half */
export async function createBrowserKey(): Promise<{ privateKey: CryptoKey; publicKey: string }> {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as CryptoKeyPair;
    return { privateKey: pair.privateKey, publicKey: base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))) };
}

/** a pass's browser key signs a session in place of a touch; for ./session's client handshake only */
export async function signSessionWithBrowserKey(privateKey: CryptoKey, transcript: SessionTranscript): Promise<string> {
    const digest = base64UrlEncode(await sessionDigest(transcript));
    return base64UrlEncode(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, canonBytes("pb-session-browser-v1", [digest]))));
}

async function browserKeyVerify(publicKey: string, signature: string, message: Uint8Array<ArrayBuffer>, path: string): Promise<void> {
    let key: CryptoKey;
    try {
        // a point off the curve doesn't import
        key = await crypto.subtle.importKey("raw", base64UrlDecode(publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    } catch {
        throw new CloudContractError("malformed", `${path}.browserKey`, "not a P-256 key");
    }
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, base64UrlDecode(signature), message);
    if (!ok) throw new CloudContractError("bad_signature", path);
}

const passFields = (p: Omit<BrowserPass, "signature">) => [p.meshId, p.credentialId, p.browserKey, p.expiresAt];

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

/** how long a link's secret S may be answered */
export const LINK_SECRET_MS = 10 * 60 * 1000;

/** what the approval page reads from its fragment, or the mobile app keeps for its own sign-in */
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

const randomId = () => base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));

/** the mobile app's secret for one sign-in: it links no mesh */
export function createDeviceSecret(): Promise<ApprovalSecret> {
    return approvalSecretFrom(randomId(), null);
}

/** reads the approval page's fragment (with or without its `#`) */
export function readApprovalFragment(fragment: string): Promise<ApprovalSecret> {
    const match = /^#?pb1\.([A-Za-z0-9_-]{43})(?:\.([A-Za-z0-9_-]{43}))?$/.exec(fragment);
    if (!match) throw new CloudContractError("malformed", "fragment", "not an approval link");
    const secret = idCodec(match[1], "fragment.secret");
    const meshId = match[2] === undefined ? null : idCodec(match[2], "fragment.meshId");
    return approvalSecretFrom(secret, meshId);
}

let takeLinkSecret: (pending: PendingLink, now: number) => string;

/**
 * A desktop's link in progress: its secret S, which mesh it links and where.
 * The daemon's trust store holds it; `verifyLinkAnswer` takes S out once, so
 * an answer can be checked once, and never after `expiresAt`.
 */
export class PendingLink {
    readonly #secret: string;
    readonly #fragment: string;
    #used = false;
    private constructor(
        secret: ApprovalSecret,
        readonly cloudOrigin: string,
        readonly appOrigin: string,
        readonly expiresAt: number,
    ) {
        this.#secret = secret.secret;
        this.meshId = secret.meshId!;
        this.secretHash = secret.secretHash;
        this.userCode = secret.userCode;
        this.#fragment = secret.fragment;
    }
    readonly meshId: string;
    /** what goes to Cloud */
    readonly secretHash: string;
    readonly userCode: string;
    /** what goes after `#` in the approval page's URL; S is in it, so it's left out of spreads and JSON */
    get fragment(): string {
        return this.#fragment;
    }

    static async create(opts: { meshId: string; cloudOrigin: string; appOrigin: string; now: number }): Promise<PendingLink> {
        const meshId = idCodec(opts.meshId, "meshId");
        const secret = await approvalSecretFrom(randomId(), meshId);
        return new PendingLink(secret, originCodec(opts.cloudOrigin, "cloudOrigin"), originCodec(opts.appOrigin, "appOrigin"), opts.now + LINK_SECRET_MS);
    }

    get used(): boolean {
        return this.#used;
    }

    static {
        takeLinkSecret = (pending, now) => {
            if (!(#secret in pending)) throw new CloudContractError("bad_proof", "pending", "not a pending link");
            if (pending.#used) throw new CloudContractError("bad_proof", "pending", "this link was already answered");
            pending.#used = true;
            if (now > pending.expiresAt) throw new CloudContractError("expired", "pending");
            return pending.#secret;
        };
    }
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

/** one passkey from Cloud's account list, or from a signed-out lookup for exactly that credential */
async function reportedPasskey(passkeys: Untrusted | ((credentialId: string) => Promise<Untrusted>), credentialId: string, path: string): Promise<ReportedPasskey> {
    const lookup = typeof passkeys === "function";
    const listed = decode(reportedPasskeysCodec, lookup ? await passkeys(credentialId) : passkeys, path);
    if (lookup && listed.length !== 1) throw new CloudContractError("wrong_target", path);
    const reported = listed.find((p) => p.credentialId === credentialId);
    if (!reported) throw new CloudContractError("wrong_target", path, "Cloud doesn't list the passkey you used");
    checkPinnable(reported.publicKeyCose, path);
    return reported;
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
    const reported = await reportedPasskey(opts.passkeys, assertion.rawId, "passkeys");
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
 * the proof, so it can't put its own key in. `pending` is used up by the
 * first call, whatever the answer.
 */
export async function verifyLinkAnswer(opts: { pending: PendingLink; answer: Untrusted; now: number }): Promise<VerifiedLinkApproval> {
    const { pending } = opts;
    const secret = takeLinkSecret(pending, opts.now);
    const answer: LinkAnswer = decode(linkAnswerCodec, opts.answer, "answer");
    const proofOk = await crypto.subtle.verify("HMAC", await hmacKey(secret), base64UrlDecode(answer.proof), proofFields({ ...answer, meshId: pending.meshId }));
    if (!proofOk) throw new CloudContractError("bad_proof", "answer.proof");
    if (answer.assertion.rawId !== answer.credentialId) throw new CloudContractError("wrong_target", "answer.credentialId");
    checkPinnable(answer.publicKeyCose, "answer.publicKeyCose");
    const purpose: Purpose = { kind: "link", approvalId: answer.approvalId, nonce: answer.nonce, secretHash: pending.secretHash, meshId: pending.meshId };
    await checkAssertion({ purpose, assertion: answer.assertion, publicKeyCose: answer.publicKeyCose, rp: relyingPartyOf(pending.appOrigin), path: "answer.assertion" });
    return mint("link_approval", {
        controller: { credentialId: answer.credentialId, publicKeyCose: answer.publicKeyCose },
        meshId: pending.meshId,
        endorsement: {
            approvalId: answer.approvalId,
            nonce: answer.nonce,
            secretHash: pending.secretHash,
            meshId: pending.meshId,
            credentialId: answer.credentialId,
            assertion: answer.assertion,
        },
        target: { cloudOrigin: pending.cloudOrigin, appOrigin: pending.appOrigin },
    });
}

/** the passkey site of an app origin: its host, and pages on exactly that origin */
export function relyingPartyOf(appOrigin: string): RelyingParty {
    const checked = originCodec(appOrigin, "appOrigin");
    return { rpId: new URL(checked).hostname, origins: [checked] };
}

// ---------------------------------------------------------------------------
// The mesh key and its link record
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

/** a computer's id: a hash of its identity key, so no listing names one computer with another's key */
export function computerIdOf(identityPublicKey: string): Promise<string> {
    return canonDigestB64("pb-computer-id-v1", [identityPublicKey]);
}

function linkRecordFields(r: LinkRecord) {
    return [
        r.meshId,
        r.epoch,
        r.linked ? "linked" : "unlinked",
        r.linked?.cloudOrigin ?? "",
        r.linked?.appOrigin ?? "",
        r.linked?.accountId ?? "",
        r.controllers.map((c) => `${c.credentialId}.${c.publicKeyCose}.${c.since}`),
        r.removed.map((x) => `${x.credentialId}.${x.since}`),
        r.lineage,
        r.handoffs.map((h) => `${h.publicKey}.${h.signature}`),
    ];
}

/**
 * A record's lineage, checked hop by hop: each mesh it names is its key's,
 * and that key handed over to the mesh after it. A record can name only the
 * meshes it truly descends from, so no other key passes for a rotation.
 */
async function checkLineage(record: LinkRecord, path: string): Promise<void> {
    let newer = record.meshId;
    for (const [i, older] of record.lineage.entries()) {
        const handoff = record.handoffs[i]!;
        if ((await meshIdOf(handoff.publicKey)) !== older) throw new CloudContractError("wrong_target", `${path}.handoffs[${i}]`, "not that mesh's key");
        await ed25519Verify(handoff.publicKey, handoff.signature, canonBytes("pb-mesh-handoff-v1", [older, newer]), `${path}.handoffs[${i}]`);
        newer = older;
    }
}

const sameAdd = (a: TrustedPasskey, b: TrustedPasskey) => a.credentialId === b.credentialId && a.publicKeyCose === b.publicKeyCose && a.since === b.since;
const byCredential = (a: Controller, b: Controller) => (a.credentialId < b.credentialId ? -1 : a.credentialId > b.credentialId ? 1 : 0);

/** both records' removals, in their order; more than a record holds is refused */
function removedUnion(a: readonly RemovedPasskey[], b: readonly RemovedPasskey[]): RemovedPasskey[] {
    const all = new Map<string, RemovedPasskey>();
    for (const r of [...a, ...b]) all.set(removedKey(r), { credentialId: r.credentialId, since: r.since });
    const keys = [...all.keys()].sort();
    if (keys.length > MESH_REMOVED_MAX) throw new CloudContractError("too_large", "record.removed", "this mesh can't remember more removed passkeys");
    return keys.map((k) => all.get(k)!);
}

/** `record` with its passkeys in `leaving` removed for good; with none left, unlinked */
function without(record: LinkRecord, leaving: readonly TrustedPasskey[], removed: readonly RemovedPasskey[] = record.removed): LinkRecord {
    const gone = removedUnion(removed, leaving.map((c) => ({ credentialId: c.credentialId, since: c.since })));
    const keys = new Set(gone.map(removedKey));
    const controllers = record.controllers.filter((c) => !keys.has(removedKey(c)));
    return { ...record, linked: controllers.length > 0 ? record.linked : null, controllers, removed: gone };
}

/**
 * A mesh's Ed25519 key: made on one computer, shared only over pairing. It
 * signs link records only through the transitions below, each from the
 * record it replaces, so nothing Cloud reports can become a controller and
 * no caller picks an epoch.
 */
export class MeshKey {
    readonly #privateKey: CryptoKey;
    private constructor(
        privateKey: CryptoKey,
        readonly publicKey: string,
        readonly meshId: string,
    ) {
        this.#privateKey = privateKey;
    }

    /** a new mesh, unlinked at epoch 0 */
    static async create(): Promise<MeshState> {
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const meshKey = await MeshKey.#from(pair.privateKey, pair.publicKey);
        return { meshKey, record: await meshKey.#signRecord({ meshId: meshKey.meshId, epoch: 0, linked: null, controllers: [], removed: [], lineage: [], handoffs: [] }) };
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

    /** certifies that `daemonKey` is computer `computerId` of this mesh, named `name`; a renamed computer is certified again */
    async certifyMember(computerId: string, daemonKey: string, name: string): Promise<string> {
        if (computerId !== (await computerIdOf(daemonKey))) throw new CloudContractError("wrong_target", "computerId", "not this key's computer");
        return this.#sign("pb-member-v2", memberFields(this.meshId, computerId, daemonKey, computerName(name, "name")));
    }

    /**
     * The pass a session touch asked for (`VerifiedSession.browserKey`), by a
     * passkey `current` trusts: every computer of this mesh opens sessions
     * to that browser key for BROWSER_PASS_MS from `now`, while it still
     * trusts the passkey. Null for a session a pass opened: a pass never
     * makes another, so the touch's expiry stands.
     */
    async browserPass(session: VerifiedSession, current: VerifiedLinkRecord, now: number): Promise<BrowserPass | null> {
        const { credentialId, browserKey } = Verified.expect(session, "session");
        if (browserKey === null) return null;
        const record = this.#current(current);
        if (!record.linked || !record.controllers.some((c) => c.credentialId === credentialId)) throw new CloudContractError("wrong_target", "session.credentialId", "not a passkey this mesh trusts");
        const pass = { meshId: this.meshId, credentialId, browserKey: browserKeyCodec(browserKey, "session.browserKey"), expiresAt: now + BROWSER_PASS_MS };
        return { ...pass, signature: await this.#sign("pb-browser-pass-v1", passFields(pass)) };
    }

    async #signRecord(record: LinkRecord): Promise<VerifiedLinkRecord> {
        const checked = linkRecordCodec(structuredClone(record), "record");
        if (checked.meshId !== this.meshId) throw new CloudContractError("wrong_target", "record.meshId");
        for (const c of checked.controllers) checkPinnable(c.publicKeyCose, "record.controllers");
        return mint("link_record", { record: checked, signature: await this.#sign("pb-link-record-v1", linkRecordFields(checked)) });
    }

    /** the record this mesh's next transition starts from */
    #current(current: VerifiedLinkRecord): LinkRecord {
        const record = Verified.expect(current, "link_record").record;
        if (record.meshId !== this.meshId) throw new CloudContractError("wrong_target", "current.meshId", "a record of another mesh");
        return record;
    }

    /**
     * Links the mesh, or adds a passkey: the one a link touch pinned. The
     * passkeys already trusted stay; only `removePasskey` and `unlink` take
     * one out. The target is a label: Cloud picks the account id, so it
     * never decides which passkeys are kept. A removed passkey comes back
     * only this way, as a new add that its old removal doesn't name; touching
     * one that is still trusted keeps its add.
     */
    async link(current: VerifiedLinkRecord, approval: VerifiedLinkApproval, accountId: string): Promise<VerifiedLinkRecord> {
        const record = this.#current(current);
        const approved = Verified.expect(approval, "link_approval");
        if (approved.meshId !== this.meshId) throw new CloudContractError("wrong_target", "approval.meshId", "a touch for another mesh");
        const { credentialId, publicKeyCose } = approved.controller;
        const trusted = record.controllers.find((c) => c.credentialId === credentialId && c.publicKeyCose === publicKeyCose);
        // the same id under another key: the old add leaves for good
        const base = without(record, record.controllers.filter((c) => c.credentialId === credentialId && c !== trusted));
        const controllers = trusted ? base.controllers : [...base.controllers, { credentialId, publicKeyCose, since: record.epoch + 1 }].sort(byCredential);
        if (controllers.length > MESH_PASSKEYS_MAX) throw new CloudContractError("too_large", "approval.controller", "this mesh trusts as many passkeys as it can");
        return this.#signRecord({ ...base, epoch: record.epoch + 1, linked: { ...approved.target, accountId }, controllers });
    }

    /** takes one passkey out for good; the last one can't go (unlink instead) */
    async removePasskey(current: VerifiedLinkRecord, credentialId: string): Promise<VerifiedLinkRecord> {
        const record = this.#current(current);
        const leaving = record.controllers.filter((c) => c.credentialId === credentialId);
        if (leaving.length === 0) throw new CloudContractError("wrong_target", "credentialId", "not a passkey this mesh trusts");
        if (leaving.length === record.controllers.length) throw new CloudContractError("wrong_target", "credentialId", "the last passkey; unlink instead");
        return this.#signRecord({ ...without(record, leaving), epoch: record.epoch + 1 });
    }

    /** unlinks the whole mesh, every passkey removed for good; an unlinked record stays as it is */
    async unlink(current: VerifiedLinkRecord): Promise<VerifiedLinkRecord> {
        const record = this.#current(current);
        if (record.linked === null) return current;
        return this.#signRecord({ ...without(record, record.controllers), epoch: record.epoch + 1 });
    }

    /** a new mesh key after an unpair: the same link and passkeys, one epoch on, remembering this mesh */
    async rotate(current: VerifiedLinkRecord): Promise<MeshState> {
        const record = this.#current(current);
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const meshKey = await MeshKey.#from(pair.privateKey, pair.publicKey);
        const lineage = [this.meshId, ...record.lineage].slice(0, MESH_LINEAGE_MAX);
        const handoff = { publicKey: this.publicKey, signature: await this.#sign("pb-mesh-handoff-v1", [this.meshId, meshKey.meshId]) };
        const handoffs = [handoff, ...record.handoffs].slice(0, MESH_LINEAGE_MAX);
        return { meshKey, record: await meshKey.#signRecord({ ...record, meshId: meshKey.meshId, epoch: record.epoch + 1, lineage, handoffs }) };
    }

    /**
     * Two records of this mesh: the higher epoch. On a tie, unlinked wins;
     * two linked records become one, one epoch on, holding only the passkeys
     * both trust (none in common: unlinked). Either way the result keeps both
     * records' removals and drops every passkey they name, so a removal is
     * never undone; a winner missing some becomes a new record, one epoch on.
     * Ed25519 is deterministic, so every computer makes the same record.
     */
    async merge(a: VerifiedLinkRecord, b: VerifiedLinkRecord): Promise<VerifiedLinkRecord> {
        const ra = this.#current(a);
        const rb = this.#current(b);
        if (ra.epoch !== rb.epoch) return ra.epoch > rb.epoch ? this.absorb(a, rb.removed) : this.absorb(b, ra.removed);
        const da = hex(await canonDigest("pb-link-record-v1", linkRecordFields(ra)));
        const db = hex(await canonDigest("pb-link-record-v1", linkRecordFields(rb)));
        if (da === db) return a;
        if (ra.linked === null || rb.linked === null) {
            if (ra.linked === null && rb.linked === null) return da > db ? this.absorb(a, rb.removed) : this.absorb(b, ra.removed);
            return ra.linked === null ? this.absorb(a, rb.removed) : this.absorb(b, ra.removed);
        }
        const highRecord = da > db ? ra : rb;
        const shared = ra.controllers.filter((c) => rb.controllers.some((d) => sameAdd(c, d)));
        return this.#signRecord({ ...without({ ...highRecord, controllers: shared }, [], removedUnion(ra.removed, rb.removed)), epoch: ra.epoch + 1 });
    }

    /**
     * `kept` with `removals` too: itself when it has them all already. The
     * new epoch is past every removal it holds.
     */
    async absorb(kept: VerifiedLinkRecord, removals: readonly RemovedPasskey[]): Promise<VerifiedLinkRecord> {
        const record = this.#current(kept);
        const removed = removedUnion(record.removed, removals);
        if (removed.length === record.removed.length) return kept;
        const epoch = Math.max(record.epoch, ...removed.map((r) => r.since)) + 1;
        return this.#signRecord({ ...without(record, [], removed), epoch });
    }
}

/** a mesh as one computer holds it: its key, and the link record it keeps */
export interface MeshState {
    meshKey: MeshKey;
    record: VerifiedLinkRecord;
}

/**
 * A mesh offered to settle, with the passkeys its computer removed itself.
 * Only those cross to another mesh: a computer taken out keeps the old key,
 * so a removal it signed there and a lagging computer heard says nothing for
 * the mesh that replaced it.
 */
export interface SettlingMesh extends MeshState {
    removedHere: readonly RemovedPasskey[];
    /** the touch that linked this mesh, if a passkey did (`endorsedBy`) */
    endorsement: Endorsement | null;
}

const memberFields = (meshId: string, computerId: string, daemonKey: string, name: string) => [meshId, computerId, daemonKey, name];

/** checks a link record a peer sent, or Cloud stored, against this mesh's own key */
export async function verifyLinkRecord(opts: { signed: Untrusted; meshKey: MeshKey }): Promise<VerifiedLinkRecord> {
    const signed = decode(signedLinkRecordCodec, opts.signed, "linkRecord");
    if (signed.record.meshId !== opts.meshKey.meshId) throw new CloudContractError("wrong_target", "linkRecord.meshId", "a record of another mesh");
    for (const c of signed.record.controllers) checkPinnable(c.publicKeyCose, "linkRecord.controllers");
    await ed25519Verify(opts.meshKey.publicKey, signed.signature, canonBytes("pb-link-record-v1", linkRecordFields(signed.record)), "linkRecord.signature");
    await checkLineage(signed.record, "linkRecord");
    return mint("link_record", signed);
}

/**
 * Which mesh a computer keeps when a paired peer offers its own (or Cloud's
 * stored envelope carries a record of the same mesh):
 * - the same mesh: `MeshKey.merge`.
 * - a rotation of the current mesh (its lineage names it): the rotation; the
 *   other way round, the current one. An old mesh never comes back, however
 *   high its epoch went on a computer that missed the rotation.
 * - two rotations of one mesh (lineages meet, neither descends): one a
 *   passkey the other's record trusts endorsed wins over one none did. A
 *   computer taken out still holds the old key and can rotate it too, as
 *   far as it likes, but no passkey of the mesh endorses that. With both
 *   endorsed, or both unlinked, the higher epoch wins, then the greater mesh
 *   id; linked and neither endorsed, the current one stays until a passkey
 *   endorses one. `lostRotation` says the current one lost: a computer
 *   whose own unpair was in it rotates again from the winner.
 * - unrelated meshes: refused; joining is pairing's own rule.
 * The same mesh keeps both records' removals. Across meshes, the winner
 * takes the passkeys the loser's computer removed itself (`removedHere`), so
 * a removal made on a mesh that lost still holds, and one only heard there
 * stays there. `kept` is "merged" when that made a new record.
 */
export async function settleMesh(current: SettlingMesh, offered: SettlingMesh): Promise<MeshState & { kept: "current" | "offered" | "merged"; lostRotation: boolean }> {
    const own = (state: MeshState, path: string) => {
        const record = Verified.expect(state.record, "link_record").record;
        if (record.meshId !== state.meshKey.meshId) throw new CloudContractError("wrong_target", path, "a record of another mesh than its key");
        return record;
    };
    const c = own(current, "current");
    const o = own(offered, "offered");
    const win = async (winner: SettlingMesh, loser: SettlingMesh, lostRotation: boolean) => {
        const record = await winner.meshKey.absorb(winner.record, loser.removedHere);
        const kept = record === current.record ? "current" : record === offered.record ? "offered" : "merged";
        return { meshKey: winner.meshKey, record, kept, lostRotation } as const;
    };
    if (c.meshId === o.meshId) {
        const record = await current.meshKey.merge(current.record, offered.record);
        const kept = record === current.record ? "current" : record === offered.record ? "offered" : "merged";
        return { meshKey: current.meshKey, record, kept, lostRotation: false };
    }
    if (o.lineage.includes(c.meshId)) return win(offered, current, false);
    if (c.lineage.includes(o.meshId)) return win(current, offered, false);
    if (c.lineage.some((id) => o.lineage.includes(id))) {
        // each side's endorsement, by a passkey the other side trusts
        const currentEndorsed = await endorsedBy(current.endorsement, c.meshId, offered.record, "current.endorsement");
        const offeredEndorsed = await endorsedBy(offered.endorsement, o.meshId, current.record, "offered.endorsement");
        const byEpoch = () => (o.epoch !== c.epoch ? o.epoch > c.epoch : o.meshId > c.meshId);
        const offeredWins = currentEndorsed !== offeredEndorsed ? offeredEndorsed
            : currentEndorsed || (c.linked === null && o.linked === null) ? byEpoch()
            : false;
        return offeredWins ? win(offered, current, true) : win(current, offered, false);
    }
    throw new CloudContractError("wrong_target", "offered.meshId", "an unrelated mesh");
}

/**
 * A record of the current mesh as it reached this computer through Cloud,
 * from another computer of the mesh. It settles as a paired computer's
 * would, but may only take away: a computer taken out keeps the mesh key
 * until the rest rotate past it, so a passkey this record adds, or a link
 * it makes or moves, is left out and only its removals are kept. Adds
 * travel over pairing, or in a rotation a trusted passkey endorsed. The
 * record to keep: `current.record` when nothing changes.
 */
export async function settleRelayedRecord(current: MeshState, relayed: VerifiedLinkRecord): Promise<VerifiedLinkRecord> {
    const mine = Verified.expect(current.record, "link_record").record;
    // the same mesh: what either side removed itself doesn't come into it
    const settled = await settleMesh({ ...current, removedHere: [], endorsement: null }, { meshKey: current.meshKey, record: relayed, removedHere: [], endorsement: null });
    const next = Verified.expect(settled.record, "link_record").record;
    const sameTarget = next.linked === null || (mine.linked !== null && next.linked.cloudOrigin === mine.linked.cloudOrigin
        && next.linked.appOrigin === mine.linked.appOrigin && next.linked.accountId === mine.linked.accountId);
    const takesAway = sameTarget && next.controllers.every((c) => mine.controllers.some((d) => sameAdd(c, d)));
    return takesAway ? settled.record : current.meshKey.absorb(current.record, Verified.expect(relayed, "link_record").record.removed);
}

/**
 * Whether a passkey `by`'s record trusts linked mesh `meshId` with touch `e`:
 * what a rotation sealed through Cloud must carry, what a paired computer's
 * word that its mesh is endorsed rests on, and what settles two rotations of
 * one mesh. A touch by a passkey `by` doesn't trust (or no longer does)
 * isn't one; a touch for another mesh, or one that doesn't check, is a lie.
 */
export async function endorsedBy(e: Endorsement | null, meshId: string, by: VerifiedLinkRecord, path: string): Promise<boolean> {
    const record = Verified.expect(by, "link_record").record;
    const controller = e && record.linked && record.controllers.find((c) => c.credentialId === e.credentialId);
    if (!e || !controller) return false;
    if (e.meshId !== meshId || e.assertion.rawId !== e.credentialId) throw new CloudContractError("wrong_target", path, "an endorsement of another mesh");
    const purpose: Purpose = { kind: "link", approvalId: e.approvalId, nonce: e.nonce, secretHash: e.secretHash, meshId: e.meshId };
    await checkAssertion({ purpose, assertion: e.assertion, publicKeyCose: controller.publicKeyCose, rp: relyingPartyOf(record.linked!.appOrigin), path });
    return true;
}

/** a linked record's controllers and passkey site; an unlinked mesh trusts no passkey */
function anchors(record: VerifiedLinkRecord, path: string): { meshId: string; controllers: readonly Controller[]; rp: RelyingParty } {
    const r = Verified.expect(record, "link_record").record;
    if (r.linked === null) throw new CloudContractError("wrong_target", path, "this mesh isn't linked");
    return { meshId: r.meshId, controllers: r.controllers, rp: relyingPartyOf(r.linked.appOrigin) };
}

// ---------------------------------------------------------------------------
// Remote sessions (./session runs them; these are its signatures)
// ---------------------------------------------------------------------------

/** the daemon's half of a session, for ./session's `respondToSession` only (not exported from the package): its identity key signs the session digest */
export async function signSessionHello(identityKey: CryptoKey, transcript: SessionTranscript): Promise<string> {
    const digest = base64UrlEncode(await sessionDigest(transcript));
    return base64UrlEncode(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, identityKey, canonBytes("pb-session-daemon-v1", [digest]))));
}

/** the daemon's check of a session touch: one of its mesh's controllers signed this session, and the browser key it asks a pass for */
export async function verifySessionTouch(opts: { transcript: SessionTranscript; assertion: Untrusted; browserKey: Untrusted; record: VerifiedLinkRecord }): Promise<VerifiedSession> {
    const { controllers, rp } = anchors(opts.record, "record");
    const assertion = decode(webAuthnAssertionCodec, opts.assertion, "assertion");
    const browserKey = decode(browserKeyCodec, opts.browserKey, "browserKey");
    const controller = controllers.find((c) => c.credentialId === assertion.rawId);
    if (!controller) throw new CloudContractError("wrong_target", "assertion", "not a passkey this computer trusts");
    await checkAssertion({ purpose: { kind: "session", transcript: opts.transcript, browserKey }, assertion, publicKeyCose: controller.publicKeyCose, rp, path: "assertion" });
    return mint("session", { credentialId: controller.credentialId, sessionDigest: base64UrlEncode(await sessionDigest(opts.transcript)), browserKey });
}

/**
 * The daemon's check of a session a pass opens: this mesh's key signed the
 * pass, it hasn't expired, this computer still trusts its passkey, and its
 * browser key signed this session.
 */
export async function verifySessionPass(opts: {
    transcript: SessionTranscript;
    pass: Untrusted;
    signature: Untrusted;
    record: VerifiedLinkRecord;
    meshPublicKey: string;
    now: number;
}): Promise<VerifiedSession> {
    const { meshId, controllers } = anchors(opts.record, "record");
    const pass = decode(browserPassCodec, opts.pass, "pass");
    const signature = decode(browserSignatureCodec, opts.signature, "signature");
    if (meshId !== (await meshIdOf(opts.meshPublicKey))) throw new CloudContractError("wrong_target", "meshPublicKey", "not this record's mesh");
    if (pass.meshId !== meshId) throw new CloudContractError("wrong_target", "pass.meshId", "a pass for another mesh");
    if (pass.expiresAt <= opts.now) throw new CloudContractError("expired", "pass.expiresAt");
    if (!controllers.some((c) => c.credentialId === pass.credentialId)) throw new CloudContractError("wrong_target", "pass.credentialId", "not a passkey this computer trusts");
    await ed25519Verify(opts.meshPublicKey, pass.signature, canonBytes("pb-browser-pass-v1", passFields(pass)), "pass.signature");
    const digest = base64UrlEncode(await sessionDigest(opts.transcript));
    await browserKeyVerify(pass.browserKey, signature, canonBytes("pb-session-browser-v1", [digest]), "signature");
    return mint("session", { credentialId: pass.credentialId, sessionDigest: digest, browserKey: null });
}

/** how many replaced mesh ids a browser keeps */
export const SUPERSEDED_MAX = 1024;

/**
 * A mesh's link record as Cloud serves it, checked against the mesh's own
 * key: what Cloud keeps the newest of, and what a browser reads a mesh's
 * lineage from. Grants no trust; nothing here can become a controller.
 */
export async function readPublishedRecord(opts: { signed: Untrusted; meshId: string; meshPublicKey: string }): Promise<{ epoch: number; lineage: readonly string[] }> {
    if (opts.meshId !== (await meshIdOf(opts.meshPublicKey))) throw new CloudContractError("wrong_target", "mesh.meshId", "not its key's mesh");
    const signed = decode(signedLinkRecordCodec, opts.signed, "linkRecord");
    if (signed.record.meshId !== opts.meshId) throw new CloudContractError("wrong_target", "linkRecord.meshId", "a record of another mesh");
    await ed25519Verify(opts.meshPublicKey, signed.signature, canonBytes("pb-link-record-v1", linkRecordFields(signed.record)), "linkRecord.signature");
    await checkLineage(signed.record, "linkRecord");
    return { epoch: signed.record.epoch, lineage: signed.record.lineage };
}

/**
 * The computers a browser may offer, from Cloud's listing: each one's id,
 * key and name certified by its mesh's key. A mesh that a newer mesh's
 * signed lineage names was replaced (an unpair rotated it), so its listings
 * are left out, and so are listings in a mesh Cloud serves nothing for or
 * one in `superseded`. A certificate that doesn't check is Cloud lying.
 *
 * `superseded` is what the browser remembers being replaced, and it learns
 * only from a mesh it opened a session to (`supersededAfter`): a lineage
 * needs only the old mesh's key, which a computer taken out still holds, so
 * a mesh Cloud merely lists could hide the one a computer that missed the
 * rotation is still on, for good, or push the memory of an old one out.
 */
export async function readListings(opts: { computers: Untrusted; meshes: Untrusted; superseded: readonly string[] }): Promise<VerifiedListing[]> {
    const meshes = decode(list(meshInfoCodec, 256), opts.meshes, "meshes");
    const computers = decode(list(listedComputerCodec, 256), opts.computers, "computers");
    const replaced = new Set(opts.superseded.map((m, i) => idCodec(m, `superseded[${i}]`)));
    const lineages = new Map<string, readonly string[]>();
    for (const mesh of meshes) {
        const { lineage } = await readPublishedRecord({ signed: untrusted(mesh.linkRecord), meshId: mesh.meshId, meshPublicKey: mesh.meshPublicKey });
        lineages.set(mesh.meshId, lineage);
        for (const old of lineage) replaced.add(old);
    }
    const live = new Map(meshes.filter((m) => !replaced.has(m.meshId)).map((m) => [m.meshId, m]));
    const listings: VerifiedListing[] = [];
    const seen = new Set<string>();
    for (const [i, computer] of computers.entries()) {
        const path = `computers[${i}]`;
        // Cloud keeps one row per computer: one listed twice is a lie about where it is
        if (seen.has(computer.computerId)) throw new CloudContractError("malformed", `${path}.computerId`, "listed twice");
        seen.add(computer.computerId);
        const mesh = live.get(computer.meshId);
        if (!mesh) continue;
        if (computer.computerId !== (await computerIdOf(computer.identityPublicKey))) throw new CloudContractError("wrong_target", `${path}.computerId`, "not its key's computer");
        await ed25519Verify(mesh.meshPublicKey, computer.memberCert, canonBytes("pb-member-v2", memberFields(mesh.meshId, computer.computerId, computer.identityPublicKey, computer.name)), `${path}.memberCert`);
        listings.push(mint("listing", { computer, mesh, lineage: lineages.get(mesh.meshId)! }));
    }
    return listings;
}

/**
 * What a browser remembers as replaced once a session to this computer
 * opened: the door then checked that the person's own passkey endorsed its
 * mesh, so the meshes that mesh's lineage names stay left out from now on.
 */
export function supersededAfter(computer: VerifiedComputer, superseded: readonly string[]): string[] {
    const { lineage } = Verified.expect(computer, "computer");
    return [...new Set([...lineage, ...superseded])].slice(0, SUPERSEDED_MAX);
}

/**
 * The browser's check, after its own session touch and before it sends
 * anything else: the key Cloud says is its passkey made that touch, that
 * passkey endorsed the listing's mesh, and the computer the listing
 * certified signed this session.
 */
export async function verifyComputer(opts: {
    transcript: SessionTranscript;
    helloSignature: string;
    /** the touch this browser just made for the session, and the browser key it asked a pass for */
    assertion: WebAuthnAssertionPayload;
    browserKey: string;
    /** the account's passkeys as Cloud lists them, or a lookup for exactly the one touched */
    passkeys: Untrusted | ((credentialId: string) => Promise<Untrusted>);
    /** the computer the person chose, as `readListings` read it */
    listing: VerifiedListing;
    /** this page's own site */
    rp: RelyingParty;
}): Promise<VerifiedComputer> {
    const { transcript } = opts;
    const { computer, mesh, lineage } = Verified.expect(opts.listing, "listing");
    if (computer.computerId !== transcript.computerId || computer.identityPublicKey !== transcript.daemonKey) throw new CloudContractError("wrong_target", "computer");
    const passkey = await reportedPasskey(opts.passkeys, opts.assertion.rawId, "passkeys");
    await checkAssertion({ purpose: { kind: "session", transcript, browserKey: opts.browserKey }, assertion: opts.assertion, publicKeyCose: passkey.publicKeyCose, rp: opts.rp, path: "assertion" });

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

    const digest = base64UrlEncode(await sessionDigest(transcript));
    await ed25519Verify(transcript.daemonKey, opts.helloSignature, canonBytes("pb-session-daemon-v1", [digest]), "helloSignature");
    return mint("computer", { computerId: computer.computerId, name: computer.name, daemonKey: computer.identityPublicKey, meshId: mesh.meshId, lineage, credentialId: passkey.credentialId, sessionDigest: digest });
}

/**
 * The browser's check when it opens a session with a pass instead of a
 * touch: the listing is in the very mesh a touched computer gave this
 * browser its pass in (whose key certified it), and the computer it
 * certified signed this session. The pass is what this browser kept, never
 * what Cloud says.
 */
export async function verifyPassComputer(opts: { transcript: SessionTranscript; helloSignature: string; pass: BrowserPass; listing: VerifiedListing }): Promise<VerifiedComputer> {
    const { transcript, pass } = opts;
    const { computer, mesh, lineage } = Verified.expect(opts.listing, "listing");
    if (computer.computerId !== transcript.computerId || computer.identityPublicKey !== transcript.daemonKey) throw new CloudContractError("wrong_target", "computer");
    if (mesh.meshId !== pass.meshId) throw new CloudContractError("wrong_target", "mesh.meshId", "not the mesh this browser's pass is for");
    const digest = base64UrlEncode(await sessionDigest(transcript));
    await ed25519Verify(transcript.daemonKey, opts.helloSignature, canonBytes("pb-session-daemon-v1", [digest]), "helloSignature");
    return mint("computer", { computerId: computer.computerId, name: computer.name, daemonKey: computer.identityPublicKey, meshId: mesh.meshId, lineage, credentialId: pass.credentialId, sessionDigest: digest });
}

// ---------------------------------------------------------------------------
// Vouches: a computer's own TLS key saying another is on its list, at a life
// ---------------------------------------------------------------------------

const vouchFields = (print: string, life: number) => [print, life];

/** a computer's TLS key (P-256, PKCS#8), to vouch with */
export function vouchKey(pkcs8: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
    return crypto.subtle.importKey("pkcs8", pkcs8, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

/** this computer's word that the computer whose certificate has fingerprint `print` is on its list at `life` */
export async function vouch(key: CryptoKey, print: string, life: number): Promise<string> {
    return base64UrlEncode(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, canonBytes("pb-vouch-v1", vouchFields(print, life)))));
}

/** whether the computer whose certificate's key is `signerSpki` (DER) vouched for `print` at `life` */
export async function vouchHolds(signerSpki: Uint8Array<ArrayBuffer>, print: string, life: number, signature: string): Promise<boolean> {
    let key: CryptoKey;
    try {
        key = await crypto.subtle.importKey("spki", signerSpki, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    } catch {
        return false; // quiet: a key that isn't one vouches for nothing
    }
    const sig = b64(64);
    try {
        sig(signature, "vouch");
    } catch {
        return false; // quiet: a signature that isn't one vouches for nothing
    }
    return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, base64UrlDecode(signature), canonBytes("pb-vouch-v1", vouchFields(print, life)));
}

// ---------------------------------------------------------------------------
// MCP grants
// ---------------------------------------------------------------------------

/** checks a grant against this computer's mesh record and clock */
export async function verifyMcpGrant(opts: { signed: Untrusted; record: VerifiedLinkRecord; computerId: string; now: number }): Promise<VerifiedMcpGrant> {
    const { meshId, controllers, rp } = anchors(opts.record, "record");
    const signed: SignedMcpGrant = decode(signedMcpGrantCodec, opts.signed, "grant");
    const { grant } = signed;
    if (grant.meshId !== meshId || grant.computerId !== opts.computerId) throw new CloudContractError("wrong_target", "grant", "a grant for another computer");
    if (grant.expiresAt <= opts.now) throw new CloudContractError("expired", "grant.expiresAt");
    if (grant.expiresAt > opts.now + MCP_GRANT_MAX_MS) throw new CloudContractError("malformed", "grant.expiresAt", "past the longest a grant may live");
    const controller = controllers.find((c) => c.credentialId === signed.credentialId);
    if (!controller || signed.assertion.rawId !== signed.credentialId) throw new CloudContractError("wrong_target", "grant.credentialId", "not a passkey this computer trusts");
    await checkAssertion({ purpose: { kind: "mcp_grant", grant }, assertion: signed.assertion, publicKeyCose: controller.publicKeyCose, rp, path: "grant.assertion" });
    return mint("mcp_grant", { grant, credentialId: controller.credentialId });
}

// ---------------------------------------------------------------------------
// Mesh facts through Cloud: sealed with the mesh secret, signed by the computer
// ---------------------------------------------------------------------------

async function meshFactsKey(meshSecret: Uint8Array, meshId: string): Promise<CryptoKey> {
    const ikm = await crypto.subtle.importKey("raw", Uint8Array.from(meshSecret), "HKDF", false, ["deriveKey"]);
    const salt = canonBytes("pb-mesh-facts-key-v1", [meshId]);
    return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: new Uint8Array() }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const meshFactsAad = (meshId: string, computerId: string, version: number) => canonBytes("pb-mesh-facts-aad-v1", [meshId, computerId, version]);
const meshFactsSigned = (e: Omit<CloudMeshFactEnvelope, "signature">) => canonBytes("pb-mesh-facts-v1", [e.meshId, e.computerId, e.version, e.updatedAt, e.iv, e.ciphertext]);

/** seals what this computer says to its mesh with the mesh secret, and signs the envelope with its identity key */
export async function sealMeshFacts(opts: {
    meshId: string;
    computerId: string;
    version: number;
    now: number;
    meshSecret: Uint8Array;
    identityKey: CryptoKey;
    facts: unknown;
}): Promise<CloudMeshFactEnvelope> {
    const plain = new TextEncoder().encode(JSON.stringify(opts.facts));
    if (plain.length > MESH_FACTS_MAX_BYTES) throw new CloudContractError("too_large", "facts");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await meshFactsKey(opts.meshSecret, opts.meshId);
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: meshFactsAad(opts.meshId, opts.computerId, opts.version) }, key, plain));
    const sealed = { meshId: opts.meshId, computerId: opts.computerId, version: opts.version, updatedAt: opts.now, iv: base64UrlEncode(iv), ciphertext: base64UrlEncode(ciphertext) };
    const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, opts.identityKey, meshFactsSigned(sealed)));
    return { ...sealed, signature: base64UrlEncode(signature) };
}

/**
 * Opens a peer's envelope: it is of this mesh, `signerKey` (the peer's identity
 * key, from this computer's own list) signed it, and it opens with the mesh
 * secret. The proof says who said it; what it says is still only `Untrusted`
 * until a codec reads it.
 */
export async function openMeshFacts(opts: { envelope: CloudMeshFactEnvelope; meshId: string; meshSecret: Uint8Array; signerKey: string }): Promise<VerifiedMeshFacts> {
    const e = opts.envelope;
    if (e.meshId !== opts.meshId) throw new CloudContractError("wrong_target", "envelope.meshId", "an envelope of another mesh");
    await ed25519Verify(opts.signerKey, e.signature, meshFactsSigned(e), "envelope.signature");
    const key = await meshFactsKey(opts.meshSecret, e.meshId);
    let plain: Uint8Array;
    try {
        plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64UrlDecode(e.iv), additionalData: meshFactsAad(e.meshId, e.computerId, e.version) }, key, base64UrlDecode(e.ciphertext)));
    } catch {
        throw new CloudContractError("bad_signature", "envelope.ciphertext", "doesn't open with this mesh's secret");
    }
    const facts = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(plain), MESH_FACTS_MAX_BYTES, "facts");
    return mint("mesh_facts", { meshId: e.meshId, computerId: e.computerId, facts });
}

// ---------------------------------------------------------------------------
// Mesh rotation through Cloud: sealed to each computer that stays, endorsed by a passkey
// ---------------------------------------------------------------------------

const X25519_PKCS8_BYTES = 48;
const ML_KEM_SEED_BYTES = 64;
let sealSecrets: (key: SealKey) => { x25519: CryptoKey; mlKem: Uint8Array };

/**
 * A computer's own seal key, X25519 and ML-KEM-768: made once and kept with
 * its trust. Its public half goes out in the computer's signed facts; a
 * rotation sealed to it opens only on this computer.
 */
export class SealKey {
    readonly #x25519: CryptoKey;
    readonly #mlKem: Uint8Array;
    readonly #stored: string;
    private constructor(x25519: CryptoKey, mlKem: Uint8Array, stored: string, readonly publicKey: string) {
        this.#x25519 = x25519;
        this.#mlKem = mlKem;
        this.#stored = stored;
    }

    static async create(): Promise<SealKey> {
        const pair = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
        const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
        return SealKey.fromStored(base64UrlEncode(concatBytes(pkcs8, crypto.getRandomValues(new Uint8Array(ML_KEM_SEED_BYTES)))));
    }

    /** the key as `export` gave it */
    static async fromStored(stored: string): Promise<SealKey> {
        const raw = base64UrlDecode(stored);
        if (raw.length !== X25519_PKCS8_BYTES + ML_KEM_SEED_BYTES) throw new CloudContractError("malformed", "sealKey");
        const x25519 = await crypto.subtle.importKey("pkcs8", raw.slice(0, X25519_PKCS8_BYTES), { name: "X25519" }, true, ["deriveBits"]);
        // WebCrypto has no public-from-private for X25519; the JWK carries both
        const jwk = await crypto.subtle.exportKey("jwk", x25519);
        if (!jwk.x) throw new CloudContractError("malformed", "sealKey", "no public half");
        const kem = ml_kem768.keygen(raw.slice(X25519_PKCS8_BYTES));
        return new SealKey(x25519, kem.secretKey, stored, base64UrlEncode(concatBytes(base64UrlDecode(jwk.x), kem.publicKey)));
    }

    /** for the trust file only */
    export(): string {
        return this.#stored;
    }

    static {
        sealSecrets = (key) => ({ x25519: key.#x25519, mlKem: key.#mlKem });
    }
}

/** what a sealed rotation holds: the new mesh whole, the touch that endorsed it, and who the sealer's list says is in the mesh */
const rotationContents = object({ key: b64(48), secret: b64_32, record: signedLinkRecordCodec, endorsement: endorsementCodec, members: (value): Untrusted => untrusted(value) });

async function rotationKey(shared: Uint8Array, sealed: Pick<SealedRotation, "meshId" | "x25519" | "mlKemCiphertext">, to: string): Promise<CryptoKey> {
    const ikm = await crypto.subtle.importKey("raw", Uint8Array.from(shared), "HKDF", false, ["deriveKey"]);
    const salt = canonBytes("pb-mesh-rotation-v1", [to, sealed.meshId, sealed.x25519, sealed.mlKemCiphertext]);
    return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: new Uint8Array() }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/**
 * Seals a mesh this computer rotated to, with its secret and the passkey
 * touch that endorsed it, to one computer's published seal key (`to`).
 * `members` is who this computer's list says is in the mesh, in whatever form
 * the caller keeps it: the computer it reaches takes it before the mesh, so
 * it never hands the new mesh to a computer the rotation took out.
 */
export async function sealMeshRotation(opts: { to: string; mesh: MeshState; secret: string; endorsement: Endorsement; members: unknown }): Promise<SealedRotation> {
    const signed = Verified.expect(opts.mesh.record, "link_record");
    const meshId = opts.mesh.meshKey.meshId;
    if (signed.record.meshId !== meshId || opts.endorsement.meshId !== meshId) throw new CloudContractError("wrong_target", "mesh", "an endorsement or record of another mesh");
    const to = sealPublicKeyCodec(opts.to, "to");
    const raw = base64UrlDecode(to);
    const own = await x25519Pair();
    const x25519Bits = await x25519Shared(own.privateKey, base64UrlEncode(raw.slice(0, 32)));
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(raw.slice(32));
    const head = { meshId, x25519: own.publicKey, mlKemCiphertext: base64UrlEncode(cipherText) };
    const plain = new TextEncoder().encode(JSON.stringify({ key: await opts.mesh.meshKey.exportForPairing(), secret: opts.secret, record: signed, endorsement: opts.endorsement, members: opts.members }));
    if (plain.length > MESH_SEAL_MAX_BYTES) throw new CloudContractError("too_large", "rotation");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await rotationKey(concatBytes(x25519Bits, sharedSecret), head, to);
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
    return { ...head, iv: base64UrlEncode(iv), ciphertext: base64UrlEncode(ciphertext) };
}

/**
 * Opens a rotation sealed to this computer, as Cloud handed it over: the new
 * mesh verifies under its own key, and one of the passkeys this computer's
 * mesh (`current`) trusts endorsed exactly that mesh, which is `current`'s own or
 * one of its rotations (lineages meet). Which mesh to keep is
 * still settleMesh's rule; this only says the offer is real. `members` is
 * the sealer's word, for the caller's own codec: only a computer that holds
 * the new mesh could have sealed it.
 */
export async function openMeshRotation(opts: { sealed: Untrusted; sealKey: SealKey; current: VerifiedLinkRecord }): Promise<{
    mesh: MeshState;
    secret: string;
    endorsement: Endorsement;
    members: Untrusted;
}> {
    const sealed = decode(sealedRotationCodec, opts.sealed, "rotation");
    const own = sealSecrets(opts.sealKey);
    const x25519Bits = await x25519Shared(own.x25519, sealed.x25519);
    const kemSecret = ml_kem768.decapsulate(base64UrlDecode(sealed.mlKemCiphertext), own.mlKem);
    const key = await rotationKey(concatBytes(x25519Bits, kemSecret), sealed, opts.sealKey.publicKey);
    let plain: Uint8Array;
    try {
        plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64UrlDecode(sealed.iv) }, key, base64UrlDecode(sealed.ciphertext)));
    } catch {
        throw new CloudContractError("bad_signature", "rotation.ciphertext", "wasn't sealed to this computer");
    }
    const contents = decode(rotationContents, parseJson(new TextDecoder("utf-8", { fatal: true }).decode(plain), MESH_SEAL_MAX_BYTES, "rotation"), "rotation");
    const meshKey = await MeshKey.fromPairing(contents.key);
    if (meshKey.meshId !== sealed.meshId) throw new CloudContractError("wrong_target", "rotation.meshId");
    const record = await verifyLinkRecord({ signed: untrusted(contents.record), meshKey });
    // only a rotation of this computer's own mesh: the members it names are let in before the mesh settles,
    // so one of an unrelated mesh (a computer removed and linked again on its own) is refused here
    const mine = Verified.expect(opts.current, "link_record").record;
    const offered = Verified.expect(record, "link_record").record;
    const related = offered.meshId === mine.meshId || offered.lineage.includes(mine.meshId) || mine.lineage.includes(offered.meshId) || mine.lineage.some((id) => offered.lineage.includes(id));
    if (!related) throw new CloudContractError("wrong_target", "rotation.meshId", "an unrelated mesh");

    const e = contents.endorsement;
    if (!(await endorsedBy(e, meshKey.meshId, opts.current, "rotation.endorsement"))) throw new CloudContractError("wrong_target", "rotation.endorsement", "not a passkey this computer trusts");
    return { mesh: { meshKey, record }, secret: contents.secret, endorsement: e, members: contents.members };
}
