// What crosses Cloud, as types and the strict codecs that read it. Every
// signed value here is checked by the signing door (./door), never by its
// reader; a decoded value is only well formed.
import type { CloudMeshFactEnvelope, CloudSensitiveAction, WebAuthnAssertionPayload } from "../types";
import { b64, b64_32, bool, CloudContractError, type Codec, int, list, nullable, object, oneOf, optional, origin, sortedSet, text } from "./codec";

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
    "mesh_mismatch",
    "no_passkeys",
    "not_allowed",
    "not_found",
    "not_scheduled_to_cancel",
    "passkey_exists",
    "passkey_management_restricted",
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

/** a 32-byte id: computers, meshes, approvals, links, grants, nonces */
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
 * A mesh's word that a browser key stands for passkey `credentialId` until
 * `expiresAt`, signed by the mesh's key on the computer the passkey touched:
 * every computer of the mesh opens sessions to that key while it still
 * trusts the passkey.
 */
export interface BrowserPass {
    meshId: string;
    credentialId: string;
    browserKey: string;
    expiresAt: number;
    signature: string;
}
export const browserPass: Codec<BrowserPass> = object({ meshId: id, credentialId, browserKey, expiresAt: int(0), signature: ed25519Signature });

export const SENSITIVE_ACTIONS = ["add_passkey", "remove_passkey", "change_email", "revoke_other_sessions", "delete_account", "approve_mcp"] as const satisfies readonly CloudSensitiveAction[];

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
// Device approval (desktop link and mobile sign-in)
// ---------------------------------------------------------------------------

export const DEVICE_KINDS = ["desktop", "mobile"] as const;

export interface DeviceStartRequest {
    deviceName: string;
    kind: (typeof DEVICE_KINDS)[number];
    /** H(["pb-link-secret-v1", S]); S never leaves the device and the page */
    secretHash: string;
    /** the mesh a desktop links; absent for mobile */
    meshId?: string;
}
export const deviceStartRequest: Codec<DeviceStartRequest> = object({
    deviceName: text(80),
    kind: oneOf(...DEVICE_KINDS),
    secretHash: b64_32,
    meshId: optional(id),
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
    meshId: string | null;
    secretHash: string;
}
export const deviceApprovalInfo: Codec<DeviceApprovalInfo> = object({
    approvalId: id,
    deviceName: text(80),
    kind: oneOf(...DEVICE_KINDS),
    nonce: id,
    expiresAt: int(0),
    meshId: nullable(id),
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
// Mesh: key, member certificates, endorsements, the link record
// ---------------------------------------------------------------------------

/** a link touch Cloud keeps for browsers: the passkey certified this mesh */
export interface Endorsement {
    approvalId: string;
    nonce: string;
    secretHash: string;
    meshId: string;
    credentialId: string;
    assertion: WebAuthnAssertionPayload;
}
export const endorsement: Codec<Endorsement> = object({
    approvalId: id,
    nonce: id,
    secretHash: b64_32,
    meshId: id,
    credentialId,
    assertion: webAuthnAssertion,
});


export interface LinkTarget {
    cloudOrigin: string;
    appOrigin: string;
    /** a routing label only: it grants nothing */
    accountId: string;
}

/**
 * The mesh's link state, signed by the mesh key; the door's `MeshKey` makes
 * every new one and `settleMesh` picks between two. Unlinked means
 * `linked: null` and no controllers.
 */
export interface LinkRecord {
    meshId: string;
    epoch: number;
    linked: LinkTarget | null;
    /** sorted by credentialId, unique */
    controllers: TrustedPasskey[];
    /**
     * every passkey that left the trusted set, named by when it was added,
     * so no record that still has it can bring it back; sorted, unique
     */
    removed: RemovedPasskey[];
    /** the meshes this one was rotated from, newest first */
    lineage: string[];
    /** each lineage mesh's key handing over to the mesh after it, so only a mesh's own key can name a rotation of it */
    handoffs: MeshHandoff[];
}
/** a mesh's public key, and its signature over its id and the id of the mesh it rotated to */
export interface MeshHandoff {
    publicKey: string;
    signature: string;
}
/** a controller, and the epoch that added it: one add, which a removal names */
export interface TrustedPasskey extends Controller {
    since: number;
}
export interface RemovedPasskey {
    credentialId: string;
    since: number;
}
/** the most passkeys one mesh trusts */
export const MESH_PASSKEYS_MAX = 32;
/** the most removals one mesh remembers; past it a removal is refused */
export const MESH_REMOVED_MAX = 64;
/** how many earlier mesh ids a record remembers */
export const MESH_LINEAGE_MAX = 16;
export interface SignedLinkRecord {
    record: LinkRecord;
    signature: string;
}
const trustedPasskey: Codec<TrustedPasskey> = object({ credentialId, publicKeyCose, since: int(1) });
export const removedPasskey: Codec<RemovedPasskey> = object({ credentialId, since: int(1) });
/** the order removals are kept in: by credential, then by when it was added */
export const removedKey = (r: RemovedPasskey) => `${r.credentialId}.${String(r.since).padStart(16, "0")}`;
export const linkRecord: Codec<LinkRecord> = (value, path) => {
    const record = object({
        meshId: id,
        epoch: int(0),
        linked: nullable(object({ cloudOrigin: origin, appOrigin: origin, accountId: text(64) })),
        controllers: list(trustedPasskey, MESH_PASSKEYS_MAX),
        removed: list(removedPasskey, MESH_REMOVED_MAX),
        lineage: list(id, MESH_LINEAGE_MAX),
        handoffs: list(object({ publicKey: b64_32, signature: ed25519Signature }), MESH_LINEAGE_MAX),
    })(value, path);
    if (new Set(record.lineage).size !== record.lineage.length || record.lineage.includes(record.meshId)) {
        throw new CloudContractError("malformed", `${path}.lineage`, "a mesh appears twice in its lineage");
    }
    if (record.handoffs.length !== record.lineage.length) throw new CloudContractError("malformed", `${path}.handoffs`, "not one per lineage mesh");
    sortedSet(credentialId, MESH_PASSKEYS_MAX)(record.controllers.map((c) => c.credentialId), `${path}.controllers`);
    const removed = record.removed.map(removedKey);
    for (let i = 1; i < removed.length; i++) if (!(removed[i - 1]! < removed[i]!)) throw new CloudContractError("malformed", `${path}.removed`, "not sorted and unique");
    for (const c of record.controllers) {
        if (c.since > record.epoch) throw new CloudContractError("malformed", `${path}.controllers`, "added after this record");
        if (removed.includes(removedKey(c))) throw new CloudContractError("malformed", `${path}.controllers`, "a removed passkey");
    }
    if (record.removed.some((r) => r.since >= record.epoch)) throw new CloudContractError("malformed", `${path}.removed`, "added after this record");
    if (record.linked === null && record.controllers.length > 0) throw new CloudContractError("malformed", `${path}.controllers`, "an unlinked record has no controllers");
    return record;
};
export const signedLinkRecord: Codec<SignedLinkRecord> = object({ record: linkRecord, signature: ed25519Signature });

/** what Cloud serves about a mesh: its key, the link record a computer of it last listed, and the passkeys' endorsements; a browser checks every piece */
export interface MeshInfo {
    meshId: string;
    meshPublicKey: string;
    linkRecord: SignedLinkRecord;
    endorsements: Endorsement[];
}
export const meshInfo: Codec<MeshInfo> = object({ meshId: id, meshPublicKey: ed25519Key, linkRecord: signedLinkRecord, endorsements: list(endorsement, 64) });

/** a computer's name as it is listed and certified */
export const computerName = text(80);

/** a computer's Cloud listing, sent with its daemon token; Cloud's answer grants nothing */
export interface ComputerListing {
    computerId: string;
    /** a fresh id for each binding, so Cloud fences the old socket */
    linkId: string;
    identityPublicKey: string;
    meshId: string;
    meshPublicKey: string;
    memberCert: string;
    daemonTokenHash: string;
    controllerCount: number;
    name: string;
    os: string;
    arch: string;
    daemonVersion: string;
}
export const computerListing: Codec<ComputerListing> = object({
    computerId: id,
    linkId: id,
    identityPublicKey: ed25519Key,
    meshId: id,
    meshPublicKey: ed25519Key,
    memberCert: ed25519Signature,
    daemonTokenHash: b64_32,
    controllerCount: int(0, 32),
    name: computerName,
    os: text(32),
    arch: text(32),
    daemonVersion: text(32),
});

/** a computer as Cloud lists it to a browser: every key is checked against the mesh */
export interface ListedComputer {
    computerId: string;
    meshId: string;
    identityPublicKey: string;
    memberCert: string;
    name: string;
    os: string;
    arch: string;
    online: boolean;
}
export const listedComputer: Codec<ListedComputer> = object({
    computerId: id,
    meshId: id,
    identityPublicKey: ed25519Key,
    memberCert: ed25519Signature,
    name: computerName,
    os: text(32),
    arch: text(32),
    online: bool,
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
    meshId: string;
    computerId: string;
    clientName: string;
    /** sorted, unique */
    scopes: string[];
    expiresAt: number;
}
export const mcpGrant: Codec<McpGrant> = object({
    grantId: id,
    meshId: id,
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
// Mesh facts: what each computer of a mesh leaves with Cloud for the others
// ---------------------------------------------------------------------------

/** the most a computer's sealed facts may hold, before sealing */
export const MESH_FACTS_MAX_BYTES = 384 * 1024;

/** sealed and signed by the door (`sealMeshFacts`): Cloud can't read, forge or change one */
export const meshFactEnvelope: Codec<CloudMeshFactEnvelope> = object({
    meshId: id,
    computerId: id,
    version: int(1),
    updatedAt: int(0),
    iv: b64(12),
    // AES-GCM adds a 16-byte tag
    ciphertext: b64([16, MESH_FACTS_MAX_BYTES + 16]),
    signature: ed25519Signature,
});

// ---------------------------------------------------------------------------
// Mesh rotation through Cloud: the new mesh sealed to each computer's seal key
// ---------------------------------------------------------------------------

/** a computer's seal key as it publishes it: X25519 (32 bytes), then ML-KEM-768 (1184) */
export const sealPublicKey = b64(32 + 1184);

/** the most a sealed rotation may hold, before sealing */
export const MESH_SEAL_MAX_BYTES = 192 * 1024;

/** a new mesh sealed by the door (`sealMeshRotation`) to one computer; `meshId` is the new mesh's, in the clear so a stale one is skipped unopened */
export interface SealedRotation {
    meshId: string;
    x25519: string;
    mlKemCiphertext: string;
    iv: string;
    ciphertext: string;
}
export const sealedRotation: Codec<SealedRotation> = object({
    meshId: id,
    x25519: b64_32,
    mlKemCiphertext: b64(1088),
    iv: b64(12),
    ciphertext: b64([17, MESH_SEAL_MAX_BYTES + 16]),
});
