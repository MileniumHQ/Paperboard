// The signing door: the one place that makes or checks a passkey touch or a
// signature over anything that crosses Cloud. Every challenge is built here
// from a typed purpose and its context, so a touch for one purpose can never
// be replayed as another, and nothing here signs bytes a caller hands in.
// Whatever a check here accepts comes out `Verified`, which nothing outside
// this file can make; trust only ever changes from a `Verified` value.
// scripts/gate/check-trust-door.ts keeps raw signing primitives out of the rest of the repo.
//
// No key is shared between computers: each signs with its own identity key,
// and the paired list (the daemon's peers) says who belongs.
import type { CloudSensitiveAction, WebAuthnAssertionPayload, WebAuthnRegistrationPayload } from "../types";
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
import { b64, CloudContractError, decode, origin as originCodec, parseJson, type Untrusted } from "./codec";
import {
    BROWSER_PASS_MS,
    type BrowserPass,
    browserPass as browserPassCodec,
    browserKey as browserKeyCodec,
    browserSignature as browserSignatureCodec,
    type ComputerCert,
    type Controller,
    type Endorsement,
    endorsement as endorsementCodec,
    endorsements as endorsementsCodec,
    FACTS_MAX_BYTES,
    FACTS_RECIPIENTS_MAX,
    type FactsEnvelope,
    factsEnvelope as factsEnvelopeCodec,
    id as idCodec,
    type LinkAnswer,
    linkAnswer as linkAnswerCodec,
    type LinkPart,
    type ListedComputer,
    listedComputers as listedComputersCodec,
    MCP_GRANT_MAX_MS,
    type McpGrant,
    type Member,
    type ReportedPasskey,
    reportedPasskeys as reportedPasskeysCodec,
    sealPublicKey as sealPublicKeyCodec,
    type SealedTo,
    type SignedMcpGrant,
    signedMcpGrant as signedMcpGrantCodec,
    type UnlockRecord,
    unlockRecord as unlockRecordCodec,
    unlockRecords as unlockRecordsCodec,
    webAuthnAssertion as webAuthnAssertionCodec,
} from "./contract";
import { ml_kem768, x25519Pair, x25519Shared } from "./hybrid";

// ---------------------------------------------------------------------------
// Verified: proof that a check in this file passed
// ---------------------------------------------------------------------------

export type VerifiedKind = "passkey" | "registration" | "link_approval" | "session" | "computer" | "mcp_grant" | "facts";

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
/** the passkey a link touch pinned, the paired computers it covered, and where this computer meant to link */
export type VerifiedLinkApproval = Verified<"link_approval", { controller: Controller; endorsement: Endorsement; target: { cloudOrigin: string; appOrigin: string } }>;
/** a remote session opened by a passkey this computer trusts: its touch, or a pass a touch got; `browserKey` is the key a touch asks a pass for */
export type VerifiedSession = Verified<"session", { credentialId: string; sessionDigest: string; browserKey: string | null }>;
/**
 * the computer a browser reached is one it trusts (a paired computer a touch
 * of its passkey covered, or certified by one) and signed this session;
 * `members` is what the browser knows of the paired computers from now on
 */
export type VerifiedComputer = Verified<"computer", { computerId: string; daemonKey: string; credentialId: string; sessionDigest: string; members: Member[] }>;
export type VerifiedMcpGrant = Verified<"mcp_grant", { grant: McpGrant; credentialId: string }>;
/** what computer `computerId` sealed to this one and signed: who said it is checked, what it says is still for a codec to read */
export type VerifiedFacts = Verified<"facts", { computerId: string; version: number; facts: Untrusted }>;

/** the passkeys a linked computer trusts, and where they sign: what the daemon's checks take */
export interface LinkTrust {
    passkeys: readonly Controller[];
    rp: RelyingParty;
}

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
    /** the paired computers as the daemon's list has them (`membersDigest`): the touch covers them */
    membersDigest: string;
}

/** which site a passkey belongs to: the app's host, and the origins its pages run on */
export interface RelyingParty {
    rpId: string;
    origins: string[];
}

export type Purpose =
    | { kind: "account"; nonce: string }
    | { kind: "register"; nonce: string }
    | { kind: "reauth"; nonce: string; action: CloudSensitiveAction }
    | { kind: "device"; approvalId: string; nonce: string; secretHash: string }
    | { kind: "link"; approvalId: string; nonce: string; secretHash: string; membersDigest: string }
    /** `sessionDigest` is the transcript's (`sessionDigest`), base64url */
    | { kind: "session"; sessionDigest: string; browserKey: string }
    | { kind: "mcp_grant"; grant: McpGrant };

/** H(SESSION_TAG, transcript): the session's one name, HKDF salt included */
export function sessionDigest(t: SessionTranscript): Promise<Uint8Array<ArrayBuffer>> {
    return canonDigest("pb-session-v2", [t.computerId, t.daemonKey, t.daemonNonce, t.clientX25519, t.clientMlKem, t.daemonX25519, t.mlKemCiphertext, t.membersDigest]);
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
            return canonDigestB64("pb-link-v2", [purpose.approvalId, purpose.nonce, purpose.secretHash, purpose.membersDigest]);
        case "session":
            return canonDigestB64("pb-session-client-v3", [purpose.sessionDigest, purpose.browserKey]);
        case "mcp_grant": {
            const g = purpose.grant;
            return canonDigestB64("pb-mcp-grant-v2", [g.grantId, g.computerId, g.clientName, g.scopes, g.expiresAt]);
        }
    }
}

/** the session purpose a browser's touch signs: the transcript's digest, and the browser key it asks a pass for */
export async function sessionPurpose(transcript: SessionTranscript, browserKey: string): Promise<Purpose> {
    return { kind: "session", sessionDigest: base64UrlEncode(await sessionDigest(transcript)), browserKey };
}

/** what a link or unlock touch covers of the paired computers */
export function membersDigest(all: readonly Member[]): Promise<string> {
    return canonDigestB64("pb-members-v1", all.map((m) => `${m.key}.${m.life}.${m.gone ? 1 : 0}`));
}

/**
 * What a browser knows of the paired computers, with what it was just told:
 * per key the higher life stands, and a removal over the same life. So an
 * older word never brings a removed computer back.
 */
export function mergeMembers(known: readonly Member[], told: readonly Member[]): Member[] {
    const all = new Map(known.map((m) => [m.key, m]));
    for (const m of told) {
        const k = all.get(m.key);
        if (!k || m.life > k.life || (m.life === k.life && m.gone && !k.gone)) all.set(m.key, { key: m.key, life: m.life, gone: m.gone });
    }
    return [...all.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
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

/** whether a computer may pin this passkey key (`checkPinnable`): for a passkey line a paired computer hands over */
export function isPinnable(publicKeyCose: string): boolean {
    try {
        checkPinnable(publicKeyCose, "publicKeyCose");
        return true;
    } catch (err) {
        if (err instanceof CloudContractError) return false;
        throw err;
    }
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
export async function sessionTouch(transcript: SessionTranscript, browserKey: string, opts: { rpId: string; allow: string[] }): Promise<WebAuthnAssertionPayload> {
    return touch(await sessionPurpose(transcript, browserKey), opts.rpId, opts.allow);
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
    /** the paired computers a desktop links (`membersDigest`); null for the mobile app */
    membersDigest: string | null;
    /** what goes after `#` in the approval page's URL */
    fragment: string;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

async function approvalSecretFrom(secret: string, digest: string | null): Promise<ApprovalSecret> {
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
        membersDigest: digest,
        fragment: digest ? `pb1.${secret}.${digest}` : `pb1.${secret}`,
    };
}

const randomId = () => base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));

/** the mobile app's secret for one sign-in: it links no computers */
export function createDeviceSecret(): Promise<ApprovalSecret> {
    return approvalSecretFrom(randomId(), null);
}

/** reads the approval page's fragment (with or without its `#`) */
export function readApprovalFragment(fragment: string): Promise<ApprovalSecret> {
    const match = /^#?pb1\.([A-Za-z0-9_-]{43})(?:\.([A-Za-z0-9_-]{43}))?$/.exec(fragment);
    if (!match) throw new CloudContractError("malformed", "fragment", "not an approval link");
    const secret = idCodec(match[1], "fragment.secret");
    const digest = match[2] === undefined ? null : idCodec(match[2], "fragment.membersDigest");
    return approvalSecretFrom(secret, digest);
}

let takeLinkSecret: (pending: PendingLink, now: number) => string;

/**
 * A desktop's link in progress: its secret S, the paired computers it links
 * and where. The daemon's trust store holds it; `verifyLinkAnswer` takes S
 * out once, so an answer can be checked once, and never after `expiresAt`.
 */
export class PendingLink {
    readonly #secret: string;
    readonly #fragment: string;
    #used = false;
    private constructor(
        secret: ApprovalSecret,
        readonly members: readonly Member[],
        readonly cloudOrigin: string,
        readonly appOrigin: string,
        readonly expiresAt: number,
    ) {
        this.#secret = secret.secret;
        this.membersDigest = secret.membersDigest!;
        this.secretHash = secret.secretHash;
        this.userCode = secret.userCode;
        this.#fragment = secret.fragment;
    }
    readonly membersDigest: string;
    /** what goes to Cloud */
    readonly secretHash: string;
    readonly userCode: string;
    /** what goes after `#` in the approval page's URL; S is in it, so it's left out of spreads and JSON */
    get fragment(): string {
        return this.#fragment;
    }

    static async create(opts: { members: readonly Member[]; cloudOrigin: string; appOrigin: string; now: number }): Promise<PendingLink> {
        const members = mergeMembers([], opts.members);
        const secret = await approvalSecretFrom(randomId(), await membersDigest(members));
        return new PendingLink(secret, members, originCodec(opts.cloudOrigin, "cloudOrigin"), originCodec(opts.appOrigin, "appOrigin"), opts.now + LINK_SECRET_MS);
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

function proofFields(a: { approvalId: string; nonce: string; membersDigest: string; credentialId: string; publicKeyCose: string; assertion: WebAuthnAssertionPayload }) {
    return canonBytes("pb-link-proof-v2", [
        a.approvalId,
        a.nonce,
        a.membersDigest,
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
    /** Cloud's approval info for this id: its secretHash and membersDigest must match the fragment */
    info: { approvalId: string; nonce: string; secretHash: string; membersDigest: string | null };
    /** The account list, or a signed-out lookup for exactly the credential touched. */
    passkeys: Untrusted | ((credentialId: string) => Promise<Untrusted>);
    rp: RelyingParty;
}): Promise<{ assertion: WebAuthnAssertionPayload; link?: LinkPart }> {
    const { approval, info } = opts;
    if (info.approvalId !== opts.approvalId || info.secretHash !== approval.secretHash || info.membersDigest !== approval.membersDigest) {
        throw new CloudContractError("wrong_target", "approval", "this approval isn't the one the link was made for");
    }
    if (approval.membersDigest === null) {
        const assertion = await touch({ kind: "device", approvalId: info.approvalId, nonce: info.nonce, secretHash: approval.secretHash }, opts.rp.rpId);
        return { assertion };
    }
    const purpose: Purpose = { kind: "link", approvalId: info.approvalId, nonce: info.nonce, secretHash: approval.secretHash, membersDigest: approval.membersDigest };
    const assertion = await touch(purpose, opts.rp.rpId);
    const reported = await reportedPasskey(opts.passkeys, assertion.rawId, "passkeys");
    await checkAssertion({ purpose, assertion, publicKeyCose: reported.publicKeyCose, rp: opts.rp, path: "passkeys" });
    const proof = new Uint8Array(
        await crypto.subtle.sign(
            "HMAC",
            await hmacKey(approval.secret),
            proofFields({ approvalId: info.approvalId, nonce: info.nonce, membersDigest: approval.membersDigest, credentialId: reported.credentialId, publicKeyCose: reported.publicKeyCose, assertion }),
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
    const proofOk = await crypto.subtle.verify("HMAC", await hmacKey(secret), base64UrlDecode(answer.proof), proofFields({ ...answer, membersDigest: pending.membersDigest }));
    if (!proofOk) throw new CloudContractError("bad_proof", "answer.proof");
    if (answer.assertion.rawId !== answer.credentialId) throw new CloudContractError("wrong_target", "answer.credentialId");
    checkPinnable(answer.publicKeyCose, "answer.publicKeyCose");
    const purpose: Purpose = { kind: "link", approvalId: answer.approvalId, nonce: answer.nonce, secretHash: pending.secretHash, membersDigest: pending.membersDigest };
    await checkAssertion({ purpose, assertion: answer.assertion, publicKeyCose: answer.publicKeyCose, rp: relyingPartyOf(pending.appOrigin), path: "answer.assertion" });
    return mint("link_approval", {
        controller: { credentialId: answer.credentialId, publicKeyCose: answer.publicKeyCose },
        endorsement: {
            approvalId: answer.approvalId,
            nonce: answer.nonce,
            secretHash: pending.secretHash,
            members: [...pending.members],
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
// Computers' own keys: who signed a session, a pass, a certificate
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

async function ed25519Sign(privateKey: CryptoKey, message: Uint8Array<ArrayBuffer>): Promise<string> {
    return base64UrlEncode(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, message)));
}

/** a computer's id: a hash of its identity key, so no listing names one computer with another's key */
export function computerIdOf(identityPublicKey: string): Promise<string> {
    return canonDigestB64("pb-computer-id-v1", [identityPublicKey]);
}

const certBytes = (subjectKey: string, life: number, expiresAt: number) => canonBytes("pb-computer-cert-v1", [subjectKey, life, expiresAt]);

/** this computer's word (`issuer` is its identity key) that the computer with identity key `subjectKey` is paired with it, at `life`, until `expiresAt` */
export async function certifyComputer(opts: { identityKey: CryptoKey; issuer: string; subjectKey: string; life: number; expiresAt: number }): Promise<ComputerCert> {
    return { issuer: opts.issuer, life: opts.life, expiresAt: opts.expiresAt, signature: await ed25519Sign(opts.identityKey, certBytes(opts.subjectKey, opts.life, opts.expiresAt)) };
}

/**
 * Whether a browser trusts the computer with identity key `key`, and as
 * which member: its own word of the paired computers (`known`) lists it, or
 * a computer that list still has certifies it at a newer life than any
 * removal the browser heard of.
 */
async function trusts(key: string, known: readonly Member[], certs: readonly ComputerCert[], now: number): Promise<Member | null> {
    const own = known.find((m) => m.key === key);
    if (own && !own.gone) return own;
    const present = new Set(known.filter((m) => !m.gone).map((m) => m.key));
    for (const [i, cert] of certs.entries()) {
        if (!present.has(cert.issuer) || cert.expiresAt <= now || (own && cert.life <= own.life)) continue;
        await ed25519Verify(cert.issuer, cert.signature, certBytes(key, cert.life, cert.expiresAt), `certs[${i}]`);
        return { key, life: cert.life, gone: false };
    }
    return null;
}

// ---------------------------------------------------------------------------
// Remote sessions (./session runs them; these are its signatures)
// ---------------------------------------------------------------------------

const daemonHelloBytes = async (t: SessionTranscript) => canonBytes("pb-session-daemon-v1", [base64UrlEncode(await sessionDigest(t))]);

/** the daemon's half of a session, for ./session's `respondToSession` only (not exported from the package): its identity key signs the session digest */
export async function signSessionHello(identityKey: CryptoKey, transcript: SessionTranscript): Promise<string> {
    return ed25519Sign(identityKey, await daemonHelloBytes(transcript));
}

/** the daemon's check of a session touch: a passkey its link trusts signed this session, and the browser key it asks a pass for */
export async function verifySessionTouch(opts: { transcript: SessionTranscript; assertion: Untrusted; browserKey: Untrusted; trust: LinkTrust }): Promise<VerifiedSession> {
    const assertion = decode(webAuthnAssertionCodec, opts.assertion, "assertion");
    const browserKey = decode(browserKeyCodec, opts.browserKey, "browserKey");
    const passkey = opts.trust.passkeys.find((c) => c.credentialId === assertion.rawId);
    if (!passkey) throw new CloudContractError("wrong_target", "assertion", "not a passkey this computer trusts");
    await checkAssertion({ purpose: await sessionPurpose(opts.transcript, browserKey), assertion, publicKeyCose: passkey.publicKeyCose, rp: opts.trust.rp, path: "assertion" });
    return mint("session", { credentialId: passkey.credentialId, sessionDigest: base64UrlEncode(await sessionDigest(opts.transcript)), browserKey });
}

const passBytes = (p: Omit<BrowserPass, "signature">) => canonBytes("pb-browser-pass-v2", [p.computerId, p.credentialId, p.browserKey, p.expiresAt]);

/** the pass a touched session gets: this computer's word that the browser key stands for the passkey touched */
export async function issueBrowserPass(opts: { identityKey: CryptoKey; computerId: string; session: VerifiedSession; now: number }): Promise<BrowserPass | null> {
    const { credentialId, browserKey } = Verified.expect(opts.session, "session");
    if (browserKey === null) return null;
    const pass = { computerId: opts.computerId, credentialId, browserKey, expiresAt: opts.now + BROWSER_PASS_MS };
    return { ...pass, signature: await ed25519Sign(opts.identityKey, passBytes(pass)) };
}

/**
 * The daemon's check of a session a pass opens: a computer this one lists
 * (`issuerKey` gives its identity key, or null) signed the pass, it hasn't
 * expired, it wasn't issued before `passesNotBefore` (the owner ended every
 * browser's access then), this computer's link still trusts its passkey,
 * and its browser key signed this session.
 */
export async function verifySessionPass(opts: {
    transcript: SessionTranscript;
    pass: Untrusted;
    signature: Untrusted;
    trust: LinkTrust;
    issuerKey: (computerId: string) => Promise<string | null>;
    passesNotBefore: number;
    now: number;
}): Promise<VerifiedSession> {
    const pass = decode(browserPassCodec, opts.pass, "pass");
    const signature = decode(browserSignatureCodec, opts.signature, "signature");
    if (pass.expiresAt <= opts.now) throw new CloudContractError("expired", "pass.expiresAt");
    if (pass.expiresAt - BROWSER_PASS_MS < opts.passesNotBefore) throw new CloudContractError("expired", "pass.expiresAt", "browser access was ended after this pass");
    if (!opts.trust.passkeys.some((c) => c.credentialId === pass.credentialId)) throw new CloudContractError("wrong_target", "pass.credentialId", "not a passkey this computer trusts");
    const issuer = await opts.issuerKey(pass.computerId);
    if (issuer === null || (await computerIdOf(issuer)) !== pass.computerId) throw new CloudContractError("wrong_target", "pass.computerId", "not a computer this one lists");
    await ed25519Verify(issuer, pass.signature, passBytes(pass), "pass.signature");
    const digest = base64UrlEncode(await sessionDigest(opts.transcript));
    await browserKeyVerify(pass.browserKey, signature, canonBytes("pb-session-browser-v1", [digest]), "signature");
    return mint("session", { credentialId: pass.credentialId, sessionDigest: digest, browserKey: null });
}

/**
 * The computers Cloud lists to a browser, each under its own key's id. This
 * says only that they are well formed: which one to trust is the browser's
 * own check at unlock (`verifyComputer`).
 */
export async function readListings(computers: Untrusted): Promise<ListedComputer[]> {
    const all = decode(listedComputersCodec, computers, "computers");
    const seen = new Set<string>();
    for (const [i, computer] of all.entries()) {
        // Cloud keeps one row per computer: one listed twice is a lie about where it is
        if (seen.has(computer.computerId)) throw new CloudContractError("malformed", `computers[${i}].computerId`, "listed twice");
        seen.add(computer.computerId);
        if (computer.computerId !== (await computerIdOf(computer.identityPublicKey))) throw new CloudContractError("wrong_target", `computers[${i}].computerId`, "not its key's computer");
    }
    return all;
}

/** the computer a session reached signed it, and its paired list as its hello gave it (the transcript covers that list) */
async function checkHello(transcript: SessionTranscript, helloSignature: string, helloMembers: readonly Member[], listing: ListedComputer): Promise<string> {
    if (listing.computerId !== transcript.computerId || listing.identityPublicKey !== transcript.daemonKey) throw new CloudContractError("wrong_target", "computer");
    if ((await membersDigest(helloMembers)) !== transcript.membersDigest) throw new CloudContractError("wrong_target", "daemonHello.members");
    await ed25519Verify(transcript.daemonKey, helloSignature, await daemonHelloBytes(transcript), "helloSignature");
    return base64UrlEncode(await sessionDigest(transcript));
}

/** what a browser knows of the paired computers once it trusts the one it reached: that computer's own list counts too */
async function trustedWith(listing: ListedComputer, known: readonly Member[], helloMembers: readonly Member[], now: number): Promise<Member[]> {
    const vouched = await trusts(listing.identityPublicKey, known, listing.certs, now);
    if (!vouched) throw new CloudContractError("not_trusted", "computer", "no computer your passkey linked vouches for this one");
    return mergeMembers(mergeMembers(known, [vouched]), helloMembers);
}

/**
 * The browser's check, after its own session touch and before it sends
 * anything else: the key Cloud says is its passkey made that touch, and the
 * computer is one that passkey's link touches covered (`endorsements`) or
 * its unlocks in other browsers verified (`unlocks`), each checked under that
 * same key, or one this browser already knows (`known`), or one certified by
 * a computer it knows. A removal the browser heard of
 * stands over all of it. The paired list that comes back is what to keep.
 */
export async function verifyComputer(opts: {
    transcript: SessionTranscript;
    helloSignature: string;
    helloMembers: readonly Member[];
    /** the touch this browser just made for the session, and the browser key it asked a pass for */
    assertion: WebAuthnAssertionPayload;
    browserKey: string;
    /** the account's passkeys as Cloud lists them, or a lookup for exactly the one touched */
    passkeys: Untrusted | ((credentialId: string) => Promise<Untrusted>);
    /** the link touches Cloud keeps for the account */
    endorsements: Untrusted;
    /** the unlock records Cloud keeps for the account (`recordUnlock`) */
    unlocks: Untrusted;
    /** the computer the person chose, as `readListings` read it */
    listing: ListedComputer;
    /** what this browser already knows of the paired computers */
    known: readonly Member[];
    /** this page's own site */
    rp: RelyingParty;
    now: number;
}): Promise<VerifiedComputer> {
    const { transcript } = opts;
    const digest = await checkHello(transcript, opts.helloSignature, opts.helloMembers, opts.listing);
    const passkey = await reportedPasskey(opts.passkeys, opts.assertion.rawId, "passkeys");
    await checkAssertion({ purpose: await sessionPurpose(transcript, opts.browserKey), assertion: opts.assertion, publicKeyCose: passkey.publicKeyCose, rp: opts.rp, path: "assertion" });

    let known = mergeMembers([], opts.known);
    for (const [i, e] of decode(endorsementsCodec, opts.endorsements, "endorsements").entries()) {
        if (e.credentialId !== passkey.credentialId) continue;
        await checkEndorsement(e, passkey.publicKeyCose, opts.rp, `endorsements[${i}]`);
        known = mergeMembers(known, e.members);
    }
    for (const [i, r] of decode(unlockRecordsCodec, opts.unlocks, "unlocks").entries()) {
        if (r.credentialId !== passkey.credentialId) continue;
        await checkUnlockRecord(r, passkey.publicKeyCose, opts.rp, `unlocks[${i}]`);
        known = mergeMembers(known, r.members);
    }
    const members = await trustedWith(opts.listing, known, opts.helloMembers, opts.now);
    return mint("computer", { computerId: opts.listing.computerId, daemonKey: transcript.daemonKey, credentialId: passkey.credentialId, sessionDigest: digest, members });
}

async function checkEndorsement(e: Endorsement, publicKeyCose: string, rp: RelyingParty, path: string): Promise<void> {
    if (e.assertion.rawId !== e.credentialId) throw new CloudContractError("wrong_target", `${path}.credentialId`);
    const purpose: Purpose = { kind: "link", approvalId: e.approvalId, nonce: e.nonce, secretHash: e.secretHash, membersDigest: await membersDigest(e.members) };
    await checkAssertion({ purpose, assertion: e.assertion, publicKeyCose, rp, path });
}

/**
 * Cloud's check of a link touch before it keeps it: the account's passkey
 * (`publicKeyCose`, as Cloud stores it) made the touch over the computers
 * and approval it names. One that fails would stop every browser's unlock
 * with that passkey (`verifyComputer`), so Cloud keeps none that would.
 */
export async function verifyEndorsement(opts: { endorsement: Untrusted; publicKeyCose: string; rp: RelyingParty }): Promise<Endorsement> {
    const endorsement = decode(endorsementCodec, opts.endorsement, "endorsement");
    await checkEndorsement(endorsement, opts.publicKeyCose, opts.rp, "endorsement");
    return endorsement;
}

const unlockBytes = (r: Pick<UnlockRecord, "credentialId" | "sessionDigest" | "members">) =>
    canonBytes("pb-unlock-members-v1", [r.credentialId, r.sessionDigest, r.members.map((m) => `${m.key}.${m.life}.${m.gone ? 1 : 0}`)]);

async function checkUnlockRecord(r: UnlockRecord, publicKeyCose: string, rp: RelyingParty, path: string): Promise<void> {
    if (r.assertion.rawId !== r.credentialId) throw new CloudContractError("wrong_target", `${path}.credentialId`);
    await checkAssertion({ purpose: { kind: "session", sessionDigest: r.sessionDigest, browserKey: r.browserKey }, assertion: r.assertion, publicKeyCose, rp, path });
    await browserKeyVerify(r.browserKey, r.signature, unlockBytes(r), `${path}.signature`);
}

/**
 * Cloud's check of an unlock record before it keeps it in place of the
 * last one: the account's passkey (`publicKeyCose`, as Cloud stores it)
 * made the touch, and its browser key signed the record. A record that
 * fails would only stop browsers' unlocks, so Cloud keeps none that would.
 */
export async function verifyUnlockRecord(opts: { record: Untrusted; publicKeyCose: string; rp: RelyingParty }): Promise<UnlockRecord> {
    const record = decode(unlockRecordCodec, opts.record, "record");
    await checkUnlockRecord(record, opts.publicKeyCose, opts.rp, "record");
    return record;
}

/**
 * What a touch unlock leaves for the account's other browsers, so the
 * computers it verified count for them as a link touch's do (rule 5). The
 * touch alone can't: a browser touches before it checks the computer, so
 * Cloud could stage a session of its own to collect a touch over a list it
 * chose. Instead the browser key the touch named signs what this browser
 * verified (`computer`), which it does only after the check. Another browser
 * takes it under the same passkey only (`verifyComputer`).
 */
export async function recordUnlock(opts: { computer: VerifiedComputer; assertion: WebAuthnAssertionPayload; browser: { privateKey: CryptoKey; publicKey: string } }): Promise<UnlockRecord> {
    const { credentialId, sessionDigest: digest, members } = Verified.expect(opts.computer, "computer");
    if (opts.assertion.rawId !== credentialId) throw new CloudContractError("wrong_target", "assertion", "not the touch this session was verified by");
    const record = { credentialId, sessionDigest: digest, browserKey: opts.browser.publicKey, assertion: opts.assertion, members: [...members] };
    const signature = base64UrlEncode(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, opts.browser.privateKey, unlockBytes(record))));
    return { ...record, signature };
}

/**
 * The browser's check when it opens a session with a pass instead of a
 * touch: the computer is one this browser knows, or certified by one it
 * knows, and it signed this session. The pass is what this browser kept,
 * never what Cloud says; with no touch, Cloud's link touches count for nothing.
 */
export async function verifyPassComputer(opts: {
    transcript: SessionTranscript;
    helloSignature: string;
    helloMembers: readonly Member[];
    pass: BrowserPass;
    listing: ListedComputer;
    known: readonly Member[];
    now: number;
}): Promise<VerifiedComputer> {
    const digest = await checkHello(opts.transcript, opts.helloSignature, opts.helloMembers, opts.listing);
    const members = await trustedWith(opts.listing, mergeMembers([], opts.known), opts.helloMembers, opts.now);
    return mint("computer", { computerId: opts.listing.computerId, daemonKey: opts.transcript.daemonKey, credentialId: opts.pass.credentialId, sessionDigest: digest, members });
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

/** checks a grant for this computer against the passkeys its link trusts and its clock */
export async function verifyMcpGrant(opts: { signed: Untrusted; trust: LinkTrust; computerId: string; now: number }): Promise<VerifiedMcpGrant> {
    const signed: SignedMcpGrant = decode(signedMcpGrantCodec, opts.signed, "grant");
    const { grant } = signed;
    if (grant.computerId !== opts.computerId) throw new CloudContractError("wrong_target", "grant", "a grant for another computer");
    if (grant.expiresAt <= opts.now) throw new CloudContractError("expired", "grant.expiresAt");
    if (grant.expiresAt > opts.now + MCP_GRANT_MAX_MS) throw new CloudContractError("malformed", "grant.expiresAt", "past the longest a grant may live");
    const passkey = opts.trust.passkeys.find((c) => c.credentialId === signed.credentialId);
    if (!passkey || signed.assertion.rawId !== signed.credentialId) throw new CloudContractError("wrong_target", "grant.credentialId", "not a passkey this computer trusts");
    await checkAssertion({ purpose: { kind: "mcp_grant", grant }, assertion: signed.assertion, publicKeyCose: passkey.publicKeyCose, rp: opts.trust.rp, path: "grant.assertion" });
    return mint("mcp_grant", { grant, credentialId: passkey.credentialId });
}

// ---------------------------------------------------------------------------
// Facts through Cloud: sealed to each listed computer, signed by the sender
// ---------------------------------------------------------------------------

const X25519_PKCS8_BYTES = 48;
const ML_KEM_SEED_BYTES = 64;
let sealSecrets: (key: SealKey) => { x25519: CryptoKey; mlKem: Uint8Array };

/**
 * A computer's own seal key, X25519 and ML-KEM-768: made once and kept with
 * its trust. Its public half goes out on its line in the paired list; facts
 * sealed to it open only on this computer.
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

const aesKey = (raw: Uint8Array) => crypto.subtle.importKey("raw", Uint8Array.from(raw), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
// each wrapping key is fresh (its own X25519 and ML-KEM secrets), so it seals once under a fixed IV
const WRAP_IV = new Uint8Array(12);

async function wrapKey(shared: Uint8Array, from: string, version: number, to: Pick<SealedTo, "computerId" | "x25519" | "mlKemCiphertext">): Promise<CryptoKey> {
    const ikm = await crypto.subtle.importKey("raw", Uint8Array.from(shared), "HKDF", false, ["deriveKey"]);
    const salt = canonBytes("pb-facts-key-v1", [from, version, to.computerId, to.x25519, to.mlKemCiphertext]);
    return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: new Uint8Array() }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const factsAad = (computerId: string, version: number) => canonBytes("pb-facts-aad-v1", [computerId, version]);
const factsSigned = (e: Omit<FactsEnvelope, "signature">) =>
    canonBytes("pb-facts-v1", [e.computerId, e.version, e.updatedAt, e.to.map((t) => `${t.computerId}.${t.x25519}.${t.mlKemCiphertext}.${t.key}`), e.iv, e.ciphertext]);

/**
 * Seals what this computer (`computerId`) says to each of `to` (its listed
 * computers' seal keys) and signs the envelope with its identity key. Each
 * new envelope takes a higher `version`, so a reader refuses an older copy.
 */
export async function sealFacts(opts: {
    computerId: string;
    version: number;
    now: number;
    identityKey: CryptoKey;
    to: readonly { computerId: string; sealKey: string }[];
    facts: unknown;
}): Promise<FactsEnvelope> {
    if (opts.to.length > FACTS_RECIPIENTS_MAX) throw new CloudContractError("too_large", "to");
    const plain = new TextEncoder().encode(JSON.stringify(opts.facts));
    if (plain.length > FACTS_MAX_BYTES) throw new CloudContractError("too_large", "facts");
    const content = crypto.getRandomValues(new Uint8Array(32));
    const to: SealedTo[] = [];
    for (const [i, r] of opts.to.entries()) {
        const raw = base64UrlDecode(sealPublicKeyCodec(r.sealKey, `to[${i}].sealKey`));
        const own = await x25519Pair();
        const x25519Bits = await x25519Shared(own.privateKey, base64UrlEncode(raw.slice(0, 32)));
        const { cipherText, sharedSecret } = ml_kem768.encapsulate(raw.slice(32));
        const head = { computerId: idCodec(r.computerId, `to[${i}].computerId`), x25519: own.publicKey, mlKemCiphertext: base64UrlEncode(cipherText) };
        const wrap = await wrapKey(concatBytes(x25519Bits, sharedSecret), opts.computerId, opts.version, head);
        to.push({ ...head, key: base64UrlEncode(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: WRAP_IV }, wrap, content))) });
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: factsAad(opts.computerId, opts.version) }, await aesKey(content), plain));
    const sealed = { computerId: opts.computerId, version: opts.version, updatedAt: opts.now, to, iv: base64UrlEncode(iv), ciphertext: base64UrlEncode(ciphertext) };
    return { ...sealed, signature: await ed25519Sign(opts.identityKey, factsSigned(sealed)) };
}

/**
 * Opens an envelope Cloud handed over: a computer this one lists signed it
 * (`signerKey` gives its identity key, or null), and it was sealed to this
 * computer (`computerId`, `sealKey`). The proof says who said it and which
 * copy; what it says is still only `Untrusted` until a codec reads it.
 */
export async function openFacts(opts: { envelope: Untrusted; signerKey: (computerId: string) => Promise<string | null>; computerId: string; sealKey: SealKey }): Promise<VerifiedFacts> {
    const e = decode(factsEnvelopeCodec, opts.envelope, "envelope");
    const signer = await opts.signerKey(e.computerId);
    if (signer === null || e.computerId !== (await computerIdOf(signer))) throw new CloudContractError("wrong_target", "envelope.computerId", "not a computer this one lists");
    await ed25519Verify(signer, e.signature, factsSigned(e), "envelope.signature");
    const mine = e.to.find((t) => t.computerId === opts.computerId);
    if (!mine) throw new CloudContractError("wrong_target", "envelope.to", "not sealed to this computer");
    const own = sealSecrets(opts.sealKey);
    const x25519Bits = await x25519Shared(own.x25519, mine.x25519);
    const kemSecret = ml_kem768.decapsulate(base64UrlDecode(mine.mlKemCiphertext), own.mlKem);
    const wrap = await wrapKey(concatBytes(x25519Bits, kemSecret), e.computerId, e.version, mine);
    let plain: Uint8Array;
    try {
        const content = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: WRAP_IV }, wrap, base64UrlDecode(mine.key)));
        plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64UrlDecode(e.iv), additionalData: factsAad(e.computerId, e.version) }, await aesKey(content), base64UrlDecode(e.ciphertext)));
    } catch {
        throw new CloudContractError("bad_signature", "envelope.ciphertext", "wasn't sealed to this computer");
    }
    const facts = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(plain), FACTS_MAX_BYTES, "facts");
    return mint("facts", { computerId: e.computerId, version: e.version, facts });
}
