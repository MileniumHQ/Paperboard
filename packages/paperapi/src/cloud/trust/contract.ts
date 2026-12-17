// What crosses Cloud, as types and the strict codecs that read it. Every
// signed value here is checked by the signing door (./door), never by its
// reader; a decoded value is only well formed.
import type { CloudSensitiveAction, WebAuthnAssertionPayload } from "../types";
import { b64, b64_32, bool, CloudContractError, type Codec, int, list, nullable, object, oneOf, optional, sortedSet, text } from "./codec";

// ---------------------------------------------------------------------------
// Error vocabulary: the codes the Worker answers with, the only ones clients map
// ---------------------------------------------------------------------------

export const CLOUD_ERROR_CODES = [
    "account_exists",
    "account_not_found",
    "already_cancelled",
    "already_current_email",
    "already_handled",
    "billing_issue_active",
    "billing_not_configured",
    "computer_already_linked",
    "computer_offline",
    "csrf_failed",
    "email_delivery_failed",
    "email_in_use",
    "email_not_configured",
    "forbidden",
    "grant_expired",
    "grant_mismatch",
    "internal",
    "invalid_action",
    "invalid_challenge",
    "invalid_client",
    "invalid_client_metadata",
    "invalid_code",
    "invalid_daemon_token",
    "invalid_email",
    "invalid_envelope",
    "invalid_grant",
    "invalid_grant_signature",
    "invalid_json",
    "invalid_origin",
    "invalid_passkey",
    "invalid_plan",
    "invalid_poll_token",
    "invalid_redirect_uri",
    "invalid_request",
    "invalid_scope",
    "invalid_signup_token",
    "invalid_token",
    "last_passkey",
    "mcp_relay_failed",
    "no_passkeys",
    "not_allowed",
    "not_found",
    "not_scheduled_to_cancel",
    "passkey_exists",
    "passkey_management_restricted",
    "passkey_not_linked",
    "rate_limited",
    "reauth_required",
    "recovery_session_restricted",
    "stale_revision",
    "stale_version",
    "too_large",
    "unauthenticated",
    "unsupported_grant_type",
    "unsupported_media_type",
    "webauthn_failed",
] as const;
export type CloudErrorCode = (typeof CLOUD_ERROR_CODES)[number];

/** the body of every Worker error */
export const cloudError = object({ error: oneOf(...CLOUD_ERROR_CODES), message: optional(text(500)) });

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

/** a 32-byte id: computers, mesh labels, approvals, links, grants, nonces */
export const id = b64_32;
/** an Ed25519 public key */
export const ed25519Key = b64_32;
/** an Ed25519 signature */
export const ed25519Signature = b64(64);
/** a WebAuthn credential id (the spec allows up to 1023 bytes) */
export const credentialId = b64([16, 1023]);
/** a COSE public key; RSA keys are the largest */
export const publicKeyCose = b64([32, 600]);
/** a browser's own P-256 key, uncompressed (0x04, x, y) */
export const browserKey = b64(65);
/** a P-256 signature as WebCrypto makes it (r, s) */
export const browserSignature = b64(64);

/** how long a browser stays unlocked after one passkey touch */
export const BROWSER_PASS_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A computer's word that a browser key stands for passkey `credentialId`
 * until `expiresAt`, signed by its identity key on the computer the passkey
 * touched: every paired computer opens sessions to that key while it lists
 * the issuer and trusts the passkey.
 */
export interface BrowserPass {
    /** the computer that issued it */
    computerId: string;
    credentialId: string;
    browserKey: string;
    expiresAt: number;
    signature: string;
}
export const browserPass: Codec<BrowserPass> = object({ computerId: id, credentialId, browserKey, expiresAt: int(0), signature: ed25519Signature });
/** Cloud → a computer over its relay: browser passes issued before `notBefore` stop counting (the owner ended every browser's access) */
export const relayPasses = object({ type: oneOf("relay:passes"), notBefore: int(0) });

export const SENSITIVE_ACTIONS = ["add_passkey", "remove_passkey", "change_email", "revoke_other_sessions", "delete_account", "approve_mcp", "end_browser_access"] as const satisfies readonly CloudSensitiveAction[];

export const webAuthnAssertion: Codec<WebAuthnAssertionPayload> = object({
    id: text(1400),
    rawId: credentialId,
    type: oneOf("public-key"),
    response: object({
        clientDataJSON: b64([32, 2048]),
        authenticatorData: b64([37, 1024]),
        signature: b64([64, 512]),
        userHandle: optional(nullable(b64([1, 64]))),
    }),
});

/** a passkey as Cloud lists it: which key it claims a credential has */
export interface ReportedPasskey {
    credentialId: string;
    publicKeyCose: string;
}
export const reportedPasskey: Codec<ReportedPasskey> = object({ credentialId, publicKeyCose });
export const reportedPasskeys = list(reportedPasskey, 64);

/** a passkey a computer accepts: pinned locally, ES256 or Ed25519 only */
export interface Controller {
    credentialId: string;
    publicKeyCose: string;
}

// ---------------------------------------------------------------------------
// Members: the paired computers' identity keys, as a link or unlock touch covers them
// ---------------------------------------------------------------------------

/**
 * A computer of the paired list by its identity key: its line's life there,
 * and whether that life ended (it was removed). Of two words about one key,
 * the higher life stands, and a removal stands over the same life.
 */
export interface Member {
    key: string;
    life: number;
    gone: boolean;
}
export const MEMBERS_MAX = 256;
const memberCodec: Codec<Member> = object({ key: ed25519Key, life: int(1), gone: bool });
/** sorted by key, one each */
export const members: Codec<Member[]> = (value, path) => {
    const all = list(memberCodec, MEMBERS_MAX)(value, path);
    for (let i = 1; i < all.length; i++) if (!(all[i - 1]!.key < all[i]!.key)) throw new CloudContractError("malformed", path, "not sorted by key, one each");
    return all;
};

// ---------------------------------------------------------------------------
// Device approval (desktop link and mobile sign-in)
// ---------------------------------------------------------------------------

export const DEVICE_KINDS = ["desktop", "mobile"] as const;

export interface DeviceStartRequest {
    deviceName: string;
    kind: (typeof DEVICE_KINDS)[number];
    /** H(["pb-link-secret-v1", S]); S never leaves the device and the page */
    secretHash: string;
    /** the paired computers a desktop links (`membersDigest`); absent for mobile */
    membersDigest?: string;
}
export const deviceStartRequest: Codec<DeviceStartRequest> = object({
    deviceName: text(80),
    kind: oneOf(...DEVICE_KINDS),
    secretHash: b64_32,
    membersDigest: optional(b64_32),
});

export interface DeviceStartAnswer {
    approvalId: string;
    pollToken: string;
    expiresAt: number;
}
export const deviceStartAnswer: Codec<DeviceStartAnswer> = object({ approvalId: id, pollToken: b64_32, expiresAt: int(0) });

/** what the approval page shows; checked against the fragment before any touch */
export interface DeviceApprovalInfo {
    approvalId: string;
    deviceName: string;
    kind: (typeof DEVICE_KINDS)[number];
    nonce: string;
    expiresAt: number;
    membersDigest: string | null;
    secretHash: string;
}
export const deviceApprovalInfo: Codec<DeviceApprovalInfo> = object({
    approvalId: id,
    deviceName: text(80),
    kind: oneOf(...DEVICE_KINDS),
    nonce: id,
    expiresAt: int(0),
    membersDigest: nullable(b64_32),
    secretHash: b64_32,
});

/** the link part the page adds: the touched passkey's key, bound to S by `proof` */
export interface LinkPart {
    credentialId: string;
    publicKeyCose: string;
    /** HMAC(S, ["pb-link-proof-v1", ...]) */
    proof: string;
}
export const linkPart: Codec<LinkPart> = object({ credentialId, publicKeyCose, proof: b64_32 });

export interface DeviceApproveRequest {
    approvalId: string;
    assertion: WebAuthnAssertionPayload;
    link?: LinkPart;
}
export const deviceApproveRequest: Codec<DeviceApproveRequest> = object({
    approvalId: id,
    assertion: webAuthnAssertion,
    link: optional(linkPart),
});

/** what a desktop's poll hands its daemon untouched: the daemon checks all of it */
export interface LinkAnswer {
    approvalId: string;
    nonce: string;
    credentialId: string;
    publicKeyCose: string;
    assertion: WebAuthnAssertionPayload;
    proof: string;
}
export const linkAnswer: Codec<LinkAnswer> = object({
    approvalId: id,
    nonce: id,
    credentialId,
    publicKeyCose,
    assertion: webAuthnAssertion,
    proof: b64_32,
});

// ---------------------------------------------------------------------------
// What a browser checks a computer by: link touches, and computers' certificates
// ---------------------------------------------------------------------------

/** a link touch Cloud keeps for browsers: the passkey covered these paired computers */
export interface Endorsement {
    approvalId: string;
    nonce: string;
    secretHash: string;
    members: Member[];
    credentialId: string;
    assertion: WebAuthnAssertionPayload;
}
export const endorsement: Codec<Endorsement> = object({
    approvalId: id,
    nonce: id,
    secretHash: b64_32,
    members,
    credentialId,
    assertion: webAuthnAssertion,
});
/** the most link touches Cloud keeps for an account */
export const ENDORSEMENTS_MAX = 64;
export const endorsements = list(endorsement, ENDORSEMENTS_MAX);

/**
 * What a touch unlock leaves for the account's other browsers: the touch
 * named `browserKey`, and that key signed the paired computers the browser
 * verified in that session (`members`). Cloud keeps the newest per passkey.
 */
export interface UnlockRecord {
    credentialId: string;
    /** the session the touch was for (`sessionDigest`) */
    sessionDigest: string;
    browserKey: string;
    assertion: WebAuthnAssertionPayload;
    members: Member[];
    signature: string;
}
export const unlockRecord: Codec<UnlockRecord> = object({
    credentialId,
    sessionDigest: b64_32,
    browserKey,
    assertion: webAuthnAssertion,
    members,
    signature: browserSignature,
});
/** one per passkey: as many as an account has passkeys */
export const unlockRecords = list(unlockRecord, 64);

/** how long a computer's certificate for another lasts; renewed while both are paired */
export const COMPUTER_CERT_MS = 30 * 24 * 60 * 60 * 1000;

/** a paired computer's word, by its identity key (`issuer`), that the computer it is listed with is one of them at `life`, until `expiresAt` */
export interface ComputerCert {
    issuer: string;
    life: number;
    expiresAt: number;
    signature: string;
}
export const computerCert: Codec<ComputerCert> = object({ issuer: ed25519Key, life: int(1), expiresAt: int(0), signature: ed25519Signature });

export interface LinkTarget {
    cloudOrigin: string;
    appOrigin: string;
    /** a routing label only: it grants nothing */
    accountId: string;
}

/** the most passkeys one link trusts */
export const LINK_PASSKEYS_MAX = 32;

/** a computer's name as it is listed */
export const computerName = text(80);

/**
 * A computer's Cloud listing, sent with its daemon token; Cloud's answer
 * grants nothing. `meshId` is only the label Cloud groups a link's computers
 * under: no check depends on it.
 */
export interface ComputerListing {
    computerId: string;
    /** this computer's binding to the link, so Cloud fences an old socket */
    linkId: string;
    identityPublicKey: string;
    meshId: string;
    daemonTokenHash: string;
    controllerCount: number;
    name: string;
    os: string;
    arch: string;
    daemonVersion: string;
    /** the listing computer's certificate for this one; none for itself */
    cert?: ComputerCert;
}
export const computerListing: Codec<ComputerListing> = object({
    computerId: id,
    linkId: id,
    identityPublicKey: ed25519Key,
    meshId: id,
    daemonTokenHash: b64_32,
    controllerCount: int(0, LINK_PASSKEYS_MAX),
    name: computerName,
    os: text(32),
    arch: text(32),
    daemonVersion: text(32),
    cert: optional(computerCert),
});

/** a computer as Cloud lists it to a browser: its name is Cloud's word, and its key is checked at unlock */
export interface ListedComputer {
    computerId: string;
    meshId: string;
    identityPublicKey: string;
    name: string;
    os: string;
    arch: string;
    online: boolean;
    certs: ComputerCert[];
}
export const listedComputer: Codec<ListedComputer> = object({
    computerId: id,
    meshId: id,
    identityPublicKey: ed25519Key,
    name: computerName,
    os: text(32),
    arch: text(32),
    online: bool,
    certs: list(computerCert, MEMBERS_MAX),
});
export const listedComputers = list(listedComputer, 256);

// ---------------------------------------------------------------------------
// MCP grants: one computer each, signed by the owner's passkey
// ---------------------------------------------------------------------------

/** the longest a grant may live */
export const MCP_GRANT_MAX_MS = 90 * 24 * 60 * 60 * 1000;

const scope = (value: unknown, path: string) => {
    const s = text(64)(value, path);
    if (!/^[a-z][a-z0-9_:.-]*$/.test(s)) throw new CloudContractError("malformed", path, "bad scope");
    return s;
};

export interface McpGrant {
    grantId: string;
    computerId: string;
    clientName: string;
    /** sorted, unique */
    scopes: string[];
    expiresAt: number;
}
export const mcpGrant: Codec<McpGrant> = object({
    grantId: id,
    computerId: id,
    clientName: text(80),
    scopes: sortedSet(scope, 32),
    expiresAt: int(1),
});

export interface SignedMcpGrant {
    grant: McpGrant;
    credentialId: string;
    assertion: WebAuthnAssertionPayload;
}
export const signedMcpGrant: Codec<SignedMcpGrant> = object({ grant: mcpGrant, credentialId, assertion: webAuthnAssertion });

/** one MCP call Cloud forwards to a computer */
export interface McpForward {
    kind: "mcp_request";
    id: string;
    grant: SignedMcpGrant;
    payload: unknown;
}
export const mcpForward: Codec<McpForward> = object({
    kind: oneOf("mcp_request"),
    id,
    grant: signedMcpGrant,
    // the MCP request itself: its own handler decodes it
    payload: (value) => value,
});

// ---------------------------------------------------------------------------
// Facts: what each paired computer leaves with Cloud for the others
// ---------------------------------------------------------------------------

/** a computer's seal key as it publishes it: X25519 (32 bytes), then ML-KEM-768 (1184) */
export const sealPublicKey = b64(32 + 1184);

/** the most a computer's sealed facts may hold, before sealing */
export const FACTS_MAX_BYTES = 384 * 1024;
/** the most computers one envelope is sealed to */
export const FACTS_RECIPIENTS_MAX = 64;

/** the envelope's content key, sealed to one computer's seal key */
export interface SealedTo {
    computerId: string;
    x25519: string;
    mlKemCiphertext: string;
    /** the 32-byte content key under AES-GCM, with its tag */
    key: string;
}
export const sealedTo: Codec<SealedTo> = object({ computerId: id, x25519: b64_32, mlKemCiphertext: b64(1088), key: b64(48) });

/** sealed to each listed computer and signed by its sender (the door's `sealFacts`): Cloud can't read, forge or change one */
export interface FactsEnvelope {
    computerId: string;
    version: number;
    updatedAt: number;
    to: SealedTo[];
    iv: string;
    ciphertext: string;
    signature: string;
}
export const factsEnvelope: Codec<FactsEnvelope> = object({
    computerId: id,
    version: int(1),
    updatedAt: int(0),
    to: list(sealedTo, FACTS_RECIPIENTS_MAX),
    iv: b64(12),
    // AES-GCM adds a 16-byte tag
    ciphertext: b64([16, FACTS_MAX_BYTES + 16]),
    signature: ed25519Signature,
});
