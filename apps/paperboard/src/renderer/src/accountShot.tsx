// Loaded only by Shotkit through the renderer's dev server.
import { render } from "solid-js/web";
import AccountMenu, { type AccountSectionId } from "./components/account/AccountMenu";
import CloudSignIn from "./components/account/CloudSignIn";
import type { CloudAccountHost } from "./components/account/host";
import type { ShellAccountState } from "../../shared/shellContract";

// "endorse": the Computers section after a removal, waiting for a sign-in to vouch for the mesh again
export function openAccountShot(shot: AccountSectionId | "signin" | "endorse") {
    const section = shot === "endorse" ? "computers" : shot;
    const now = Date.now();
    const expiresAt = now + 86_400_000;
    const session = { id: "here", name: "Studio", kind: "desktop" as const, passkeyId: null, createdAt: now, expiresAt, lastSeenAt: now, current: true };
    const state: ShellAccountState = {
        account: { id: "account", email: "alex@example.org", emailVerified: true, createdAt: now },
        session, sessions: [session], canManagePasskeys: false, canChangeEmail: false,
        passkeys: [{ id: "key", name: "Mac", algorithm: -7, publicKeyCose: "key", createdAt: now, lastUsedAt: now, transports: [], backedUp: true }],
        computers: ["Studio", "Laptop"].map((name) => ({
            id: name, computerId: name, linkId: name, meshId: "home", name, os: "darwin", arch: "arm64", daemonVersion: "1",
            online: true, lastSeenAt: now, linkedAt: now, identityPublicKey: name, memberCert: name, controllerCount: 1,
        })),
        subscription: { planId: null, status: "none", revision: 1, currentPeriodEnd: null, pendingPlanId: null, billingIssue: null, cancelAtPeriodEnd: false, hasPaymentMethod: false, paymentSummary: null },
        mcpGrants: [], plans: [], billingHistory: [{ id: "bill", createdAt: now, kind: "payment_succeeded", amountCents: 299, receiptUrl: "https://example.org/billing/receipts/bill" }],
    };
    const read = async () => state;
    const done = async () => undefined;
    const host: CloudAccountHost = {
        kind: "desktop", webOrigin: "https://example.org", api: null, signedIn: () => section !== "signin", open: done,
        service: {
            state: read, subscribe: read, cancel: read, resume: read, renameSession: read, revokeSession: read, paymentPortal: done, signOut: done,
            local: async () => ({ meshId: "home", linked: true, needsEndorsement: shot === "endorse", rotationProblem: null, controllers: ["passkey"], grants: [{ grantId: "app", clientName: "Assistant", expiresAt }] }),
            revokeMcpGrant: done, unlinkMesh: done,
        },
        signIn: {
            start: async (attemptId) => ({ attemptId, userCode: "B5EN-KJ79", verificationUrl: "https://example.org/auth/device", expiresAt }),
            poll: async () => ({ status: "pending" }), cancel: done,
        },
    };
    render(() => section === "signin"
        ? <CloudSignIn open host={host} onClose={done} onSignedIn={done} />
        : <AccountMenu open host={host} section={section} onClose={done} onSection={done} onSignedOut={done} />,
    document.body.appendChild(document.createElement("div")));
}
