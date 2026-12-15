// Shared protocol & contract types for Paperboard Cloud (Worker, Daemon, Desktop, Web, Mobile).
// No English prose in server responses: structured kinds + typed fields are localized on the client.

export const CLOUD_E2E_ALG = "x25519-mlkem768-aes256gcm-v1" as const;
export type CloudE2EAlgorithmId = typeof CLOUD_E2E_ALG;

export type CloudSessionKind = "browser" | "desktop" | "mobile" | "recovery";

export type CloudPlanId = "starter" | "plus" | "pro";

export type CloudPlanFeatureKey =
    | "remote_access"
    | "mesh_sync"
    | "mcp_access"
    | "http_tunnels_3"
    | "http_tunnels_5"
    | "http_tunnels_10"
    | "full_tunnels"
    | "backup_storage_100gb"
    | "backup_storage_500gb"
    | "higher_bandwidth";

export interface CloudPlan {
    id: CloudPlanId;
    priceCents: number;
    currency: "USD";
    interval: "month";
    domainLimit: number;
    storageGb: number;
    features: CloudPlanFeatureKey[];
}

export type CloudSubscriptionStatus =
    | "none"
    | "active"
    | "past_due"
    | "disputed"
    | "suspended"
    | "cancelled";

export interface CloudBillingIssue {
    kind: "payment_failed" | "disputed" | "suspended";
    since: number;
    amountCents?: number;
    canUpdatePayment: boolean;
}

export interface CloudSubscription {
    planId: CloudPlanId | null;
    status: CloudSubscriptionStatus;
    revision: number;
    currentPeriodEnd: number | null;
    cancelAtPeriodEnd: boolean;
    pendingPlanId: CloudPlanId | null;
    billingIssue: CloudBillingIssue | null;
    hasPaymentMethod: boolean;
    paymentSummary: { brand: string; last4: string } | null;
}

export interface CloudSubscriptionQuote {
    targetPlanId: CloudPlanId;
    currentPlanId: CloudPlanId | null;
    revision: number;
    immediateChargeCents: number;
    recurringCents: number;
    currency: "USD";
    effectiveAt: "now" | "period_end";
    /** Explicitly discloses when selecting a plan will turn auto-renewal back on. */
    reEnablesRenewal: boolean;
}

export type CloudBillingEventKind =
    | "subscribed"
    | "plan_changed"
    | "renewal_cancelled"
    | "renewal_resumed"
    | "cancelled_immediately"
    | "payment_succeeded"
    | "payment_failed"
    | "dispute_opened"
    | "dispute_resolved"
    | "refunded"
    | "payment_method_updated";

export interface CloudBillingEvent {
    id: string;
    kind: CloudBillingEventKind;
    createdAt: number;
    planId?: CloudPlanId;
    previousPlanId?: CloudPlanId;
    amountCents?: number;
    currency?: "USD";
    receiptUrl?: string;
}

export interface CloudPasskey {
    id: string;
    name: string;
    algorithm: number;
    /** Base64url-encoded COSE public key bytes (the daemon pins this directly). */
    publicKeyCose: string;
    createdAt: number;
    lastUsedAt: number | null;
    transports: string[];
    backedUp: boolean;
}

export interface CloudSessionInfo {
    id: string;
    kind: CloudSessionKind;
    name: string;
    passkeyId: string | null;
    createdAt: number;
    lastSeenAt: number;
    expiresAt: number;
    current: boolean;
}

export interface CloudComputer {
    id: string;
    name: string;
    os: string;
    arch: string;
    daemonVersion: string;
    online: boolean;
    lastSeenAt: number;
    linkedAt: number;
    /** Base64url-encoded Ed25519 public identity key of the daemon. */
    identityPublicKey: string;
    /** Number of passkey public keys pinned on this computer (informational; computer is the judge). */
    pinnedPasskeyCount: number;
    /** the mesh it is in: its paired computers, which link and unlink together */
    meshId: string;
}

export type McpScope = "discover" | "read" | "run" | "run_dangerous";

export interface McpGrantSummary {
    id: string;
    clientId: string;
    clientName: string;
    scopes: McpScope[];
    computerIds: string[];
    createdAt: number;
    expiresAt: number;
    lastUsedAt: number | null;
    passkeyId: string;
}

/** Signed by the owner's passkey (or pinned-passkey-verified session) and verified by the daemon. */
export interface McpSignedGrant {
    version: 1;
    grantId: string;
    accountId: string;
    clientId: string;
    clientName: string;
    scopes: McpScope[];
    computerIds: string[];
    issuedAt: number;
    expiresAt: number;
    passkeyId: string;
    /** WebAuthn assertion proving the owner's pinned passkey approved this exact grant payload. */
    webauthn: WebAuthnAssertionPayload;
}

export interface CloudAccountState {
    account: {
        id: string;
        email: string;
        emailVerified: boolean;
        createdAt: number;
    };
    session: CloudSessionInfo;
    /** True only for a passkey-authenticated browser/mobile session (never recovery, never desktop). */
    canManagePasskeys: boolean;
    /** True only when the session has a passkey (never recovery). */
    canChangeEmail: boolean;
    passkeys: CloudPasskey[];
    sessions: CloudSessionInfo[];
    computers: CloudComputer[];
    subscription: CloudSubscription;
    billingHistory: CloudBillingEvent[];
    mcpGrants: McpGrantSummary[];
    plans: CloudPlan[];
}

export interface CloudDeviceApprovalStart {
    approvalId: string;
    /** Short human-readable code (e.g. "ABCD-1234") shown in BOTH app and browser to prevent phishing. */
    userCode: string;
    /** Browser URL the desktop opens so the user's password manager can run WebAuthn. */
    verificationUrl: string;
    /** Secret poll token kept only by the requesting desktop app. */
    pollToken: string;
    expiresAt: number;
}

export interface CloudDeviceApprovalPoll {
    status: "pending" | "approved" | "denied" | "expired";
    sessionToken?: string;
    sessionId?: string;
    expiresAt?: number;
    /** how the owner's passkey approved a desktop: the computer checks it against its own link challenge */
    linkProof?: CloudDeviceLinkProof;
}

/**
 * The passkey's approval of a desktop's sign-in. It signed
 * deviceApprovalChallenge(nonce, the computer's link challenge), so the
 * computer that issued that challenge can check it was the owner, itself.
 */
export interface CloudDeviceLinkProof {
    assertion: WebAuthnAssertionPayload;
    /** Cloud's own challenge for this approval */
    nonce: string;
}

/** What the approval page shows about a sign-in waiting for it. */
export interface CloudDeviceApprovalInfo {
    approvalId: string;
    deviceName: string;
    kind: "desktop" | "mobile";
    userCode: string;
    expiresAt: number;
    /** what the passkey signs to approve: deviceApprovalChallenge of Cloud's nonce and, for a desktop, its computer's link challenge */
    challenge: string;
}

export interface WebAuthnRegistrationPayload {
    id: string;
    rawId: string;
    type: "public-key";
    response: {
        clientDataJSON: string;
        attestationObject: string;
        transports?: string[];
    };
}

export interface WebAuthnAssertionPayload {
    id: string;
    rawId: string;
    type: "public-key";
    response: {
        clientDataJSON: string;
        authenticatorData: string;
        signature: string;
        userHandle?: string | null;
    };
}

/** Sensitive action re-authentication token minted after a fresh WebAuthn assertion. */
export type CloudSensitiveAction =
    | "add_passkey"
    | "remove_passkey"
    | "change_email"
    | "revoke_other_sessions"
    | "delete_account"
    | "approve_mcp";

// ---------------------------------------------------------------------------
// E2E Encrypted Remote Access Protocol (Cloud DeviceLink DO relays blindly)
// ---------------------------------------------------------------------------

/** Client -> Relay -> Daemon: start an E2E remote session. */
export interface RelayClientHello {
    type: "e2e:client_hello";
    algorithm: CloudE2EAlgorithmId;
    clientId: string;
    /** Base64url raw 32-byte ephemeral X25519 public key. */
    x25519PublicKey: string;
    /** Base64url 1184-byte ephemeral ML-KEM-768 encapsulation key. */
    mlKemPublicKey: string;
}

/** Daemon -> Relay -> Client: nonce + daemon's ephemeral hybrid share signed by daemon Ed25519 identity key. */
export interface RelayDaemonHello {
    type: "e2e:daemon_hello";
    algorithm: CloudE2EAlgorithmId;
    computerId: string;
    /** Base64url 32-byte fresh random nonce generated by the daemon. */
    daemonNonce: string;
    /** Base64url raw 32-byte ephemeral X25519 public key. */
    x25519PublicKey: string;
    /** Base64url 1088-byte ML-KEM-768 ciphertext encapsulated to client's mlKemPublicKey. */
    mlKemCiphertext: string;
    /** Base64url Ed25519 signature by the daemon's identity key over the server-hello transcript. */
    daemonSignature: string;
    /** Allowed passkey credential IDs pinned on this computer (for WebAuthn allowCredentials). */
    pinnedPasskeyIds: string[];
}

/** Client -> Relay -> Daemon: WebAuthn assertion signing the full handshake transcript (or MCP signed grant). */
export interface RelayClientAuth {
    type: "e2e:client_auth";
    authKind: "passkey" | "mcp_grant";
    /** Required when authKind === "passkey": WebAuthn assertion whose challenge is the transcript hash. */
    assertion?: WebAuthnAssertionPayload;
    /** Required when authKind === "mcp_grant": owner-signed grant + client proof. */
    mcpGrant?: McpSignedGrant;
}

/** Daemon -> Relay -> Client: handshake accepted (or rejected). */
export interface RelayAuthResult {
    type: "e2e:auth_result";
    ok: boolean;
    error?: string;
}

/** Encrypted tunnel frame carried bidirectionally once handshake completes. */
export interface RelayEncryptedFrame {
    type: "e2e:frame";
    /** Monotonic 64-bit sequence number per direction (prevents replay & reordering). */
    seq: number;
    /** Base64url AES-256-GCM ciphertext + 16-byte tag. */
    ciphertext: string;
}

export type RelayWireMessage =
    | RelayClientHello
    | RelayDaemonHello
    | RelayClientAuth
    | RelayAuthResult
    | RelayEncryptedFrame
    | { type: "relay:peer_offline"; computerId: string }
    | { type: "relay:client_left"; clientId: string }
    | { type: "relay:error"; code: string; message: string }
    | { type: "relay:ping"; ts: number }
    | { type: "relay:pong"; ts: number };

/**
 * A frame between the relay and a daemon, which serves many clients on one
 * socket: the relay names the client on each frame it hands over, and the
 * daemon names it on each answer.
 */
export type RelayRoutedMessage = RelayWireMessage & { clientId: string };

/** Inner plaintext messages decrypted inside RelayEncryptedFrame. */
export type TunnelInnerMessage =
    | { kind: "rpc_request"; id: string; method: string; params?: unknown }
    | { kind: "rpc_response"; id: string; result?: unknown; error?: { code: string; message: string } }
    | {
          kind: "http_request";
          id: string;
          method: string;
          path: string;
          headers: Record<string, string>;
          bodyBase64?: string;
      }
    | {
          kind: "http_response";
          id: string;
          status: number;
          headers: Record<string, string>;
          bodyBase64?: string;
      }
    // PaperCrane sockets to the computer's daemon, carried whole: each text
    // frame as it was sent, both ways. Optional `channel` multiplexes independent
    // sockets (the shell + each open panel iframe) over one E2E tunnel.
    | { kind: "crane"; data: string; channel?: string }
    | { kind: "crane_closed"; reason: string; channel?: string }
    | { kind: "mcp_request"; id: string; payload: unknown }
    | { kind: "mcp_response"; id: string; payload: unknown };

/** Encrypted mesh fact blob stored in AccountHub DO — Cloud cannot decrypt or forge contents. */
export interface CloudMeshFactEnvelope {
    meshId: string;
    computerId: string;
    version: number;
    updatedAt: number;
    /** Base64url 12-byte AES-GCM IV. */
    iv: string;
    /** Base64url AES-256-GCM ciphertext (includes authenticated tag). */
    ciphertext: string;
    /** Base64url Ed25519 signature by the uploading daemon's identity key over (meshId|computerId|version|iv|ciphertext). */
    signature: string;
}
