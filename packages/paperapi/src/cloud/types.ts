// Shared protocol & contract types for Paperboard Cloud (Worker, Daemon, Desktop, Web, Mobile).
// No English prose in server responses: structured kinds + typed fields are localized on the client.

import type { MeshInfo } from "./trust";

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
    /** Base64url-encoded COSE public key bytes. */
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
    computerId: string;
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
    controllerCount: number;
    memberCert: string;
    linkId: string;
    /** the mesh it is in: its paired computers, which link and unlink together */
    meshId: string;
}

export type McpScope = "discover" | "read" | "run" | "run_dangerous";

/**
 * JSON-RPC error codes a computer answers a refused MCP grant with. Invalid:
 * the grant will never hold there again (revoked, expired, its passkey or
 * mesh gone), so Cloud answers the client 401 and it signs in again.
 * Forbidden: the grant holds, but not for this call, or not yet.
 */
export const MCP_GRANT_INVALID = -32001;
export const MCP_GRANT_FORBIDDEN = -32003;

export interface McpGrantSummary {
    id: string;
    clientId: string;
    clientName: string;
    scopes: McpScope[];
    meshId: string;
    computerId: string;
    createdAt: number;
    expiresAt: number;
    lastUsedAt: number | null;
    credentialId: string;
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
    meshes: MeshInfo[];
    subscription: CloudSubscription;
    billingHistory: CloudBillingEvent[];
    mcpGrants: McpGrantSummary[];
    plans: CloudPlan[];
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

/** Inner plaintext messages decrypted inside a session frame. */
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
    /** Base64url Ed25519 signature by the uploading daemon's identity key over every field above (trust door `sealMeshFacts`). */
    signature: string;
}
