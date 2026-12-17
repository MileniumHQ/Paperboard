import type { CloudAccountState } from "@mileniumhq/paperapi/cloud";
import { computerCert, endorsements, unlockRecords, bool, credentialId, id, int, list, nullable, object, oneOf, optional, publicKeyCose, text, type Codec } from "@mileniumhq/paperapi/cloud/trust";

// The contract audit checks declared fields. Cloud can also return undeclared
// fields in JSON, including inside the session metadata handed to the shell.
export function checkCloudAnswer(value: unknown, path: string[] = []): void {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
        const publicId = key === "credentialId" && path.length === 2 && path[0] === "mcpGrants" && /^\d+$/.test(path[1]!);
        if (!publicId && /token|secret|password|passphrase|cookie|credential|private|apikey/i.test(key)) {
            throw new Error("Unexpected credential in Cloud account response");
        }
        checkCloudAnswer(child, [...path, key]);
    }
}

const timestamp = int(0, 8_640_000_000_000_000);
const session = object({
    id: text(128), kind: oneOf("browser", "desktop", "mobile", "recovery"), name: text(128), passkeyId: nullable(credentialId),
    createdAt: timestamp, lastSeenAt: timestamp, expiresAt: timestamp, current: bool,
});
const planId = oneOf("starter", "plus", "pro");
export const plans = list(object({
    id: planId, priceCents: int(0), currency: oneOf("USD"), interval: oneOf("month"), domainLimit: int(0), storageGb: int(0),
    features: list(oneOf("remote_access", "mesh_sync", "mcp_access", "http_tunnels_3", "http_tunnels_5", "http_tunnels_10", "full_tunnels", "backup_storage_100gb", "backup_storage_500gb", "higher_bandwidth"), 32),
}), 3);
export const grants = list(object({
    id, clientId: text(256), clientName: text(80), scopes: list(oneOf("discover", "read", "run", "run_dangerous"), 4),
    computerId: id, createdAt: timestamp, expiresAt: timestamp, lastUsedAt: nullable(timestamp), credentialId,
}), 256);
export const accountState: Codec<CloudAccountState> = object({
    account: object({ id: text(64), email: text(320), emailVerified: bool, createdAt: timestamp }),
    session, sessions: list(session, 256), canManagePasskeys: bool, canChangeEmail: bool,
    passkeys: list(object({
        id: credentialId, name: text(128), algorithm: int(-257, -1), publicKeyCose,
        createdAt: timestamp, lastUsedAt: nullable(timestamp), transports: list(text(32), 16), backedUp: bool, needsLink: bool,
    }), 64),
    computers: list(object({
        id, computerId: id, name: text(80), os: text(32), arch: text(32), daemonVersion: text(32), online: bool,
        lastSeenAt: timestamp, linkedAt: timestamp, identityPublicKey: id, controllerCount: int(0, 32), linkId: id, meshId: id,
        certs: list(computerCert, 64),
    }), 256),
    subscription: object({
        planId: nullable(planId), status: oneOf("none", "active", "past_due", "disputed", "suspended", "cancelled"),
        revision: int(0), currentPeriodEnd: nullable(timestamp), cancelAtPeriodEnd: bool, pendingPlanId: nullable(planId),
        billingIssue: nullable(object({ kind: oneOf("payment_failed", "disputed", "suspended"), since: timestamp, amountCents: optional(int(0)), canUpdatePayment: bool })),
        hasPaymentMethod: bool, paymentSummary: nullable(object({ brand: text(64), last4: text(4, 4) })),
    }),
    billingHistory: list(object({
        id: text(128), kind: oneOf("subscribed", "plan_changed", "renewal_cancelled", "renewal_resumed", "cancelled_immediately", "payment_succeeded", "payment_failed", "dispute_opened", "dispute_resolved", "refunded", "payment_method_updated"),
        createdAt: timestamp, planId: optional(planId), previousPlanId: optional(planId), amountCents: optional(int(-Number.MAX_SAFE_INTEGER)),
        currency: optional(oneOf("USD")), receiptUrl: optional(text(2048)),
    }), 1024),
    endorsements, unlocks: unlockRecords, mcpGrants: grants, plans,
});
export const changedState = object({ state: accountState });
export const okAnswer = object({ ok: bool });
export const portalAnswer = object({ url: text(2048) });
