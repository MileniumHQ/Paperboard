import { afterEach, describe, expect, it } from "bun:test";
import { createCloudApi } from "../../src/renderer/src/components/account/cloudApi";

const originalFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = originalFetch;
});

function accountFixture(sessionId: string, accountId = "acct-1") {
    const session = {
        id: sessionId,
        kind: "browser",
        name: "Browser",
        passkeyId: null,
        createdAt: 1,
        lastSeenAt: 1,
        expiresAt: 10_000,
        current: true,
    };
    return {
        account: { id: accountId, email: `${accountId}@example.com`, emailVerified: true, createdAt: 1 },
        session,
        sessions: [session],
        canManagePasskeys: true,
        canChangeEmail: true,
        passkeys: [],
        computers: [],
        endorsements: [],
        unlocks: [],
        mcpGrants: [],
        subscription: {
            planId: null,
            status: "none",
            revision: 1,
            currentPeriodEnd: null,
            cancelAtPeriodEnd: false,
            pendingPlanId: null,
            billingIssue: null,
            hasPaymentMethod: false,
            paymentSummary: null,
        },
        billingHistory: [],
        plans: [],
    };
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("createCloudApi session generation", () => {
    it("drops a late successful account() answer after logout and clears sessionId before logout settles", async () => {
        const sentHeaders: Array<string | null> = [];
        const slowAccount = Promise.withResolvers<Response>();
        const slowLogout = Promise.withResolvers<Response>();
        let call = 0;

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const headers = new Headers(init?.headers);
            sentHeaders.push(headers.get("x-paperboard-session"));
            call++;
            if (url.endsWith("/v1/account") && call === 1) return jsonResponse(accountFixture("sess-1"));
            if (url.endsWith("/v1/account") && call === 2) return slowAccount.promise;
            if (url.endsWith("/v1/auth/logout")) return slowLogout.promise;
            return jsonResponse({ ok: true });
        }) as typeof fetch;

        const api = createCloudApi({ origin: "https://app.test", auth: { kind: "cookie" } });

        // 1. Initial load establishes sess-1
        await api.account();

        // 2. Start a second account() request while signed in as sess-1
        const staleLoad = api.account();
        expect(sentHeaders[1]).toBe("sess-1");

        // 3. Logout starts: must clear sessionId synchronously BEFORE Cloud responds,
        //    while still sending sess-1 on the logout request itself.
        const logoutPromise = api.logout();
        // A request issued right now (before logout finishes) must NOT send sess-1
        await api.deviceDeny("approval-1");
        expect(sentHeaders[2]).toBe("sess-1"); // logout request
        expect(sentHeaders[3]).toBeNull(); // post-logout request has no session header

        // 4. Even if the earlier account() resolves AFTER logout, it must NOT restore sess-1
        slowAccount.resolve(jsonResponse(accountFixture("sess-1")));
        await staleLoad;
        await api.deviceDeny("approval-2");
        expect(sentHeaders[4]).toBeNull();

        slowLogout.resolve(jsonResponse({ ok: true }));
        await logoutPromise;
    });

    it("drops a late successful answer and late 401 from an older session after switching sessions", async () => {
        const sentHeaders: Array<string | null> = [];
        const staleAccount = Promise.withResolvers<Response>();
        const stale401 = Promise.withResolvers<Response>();
        let signedOutCount = 0;

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const headers = new Headers(init?.headers);
            sentHeaders.push(headers.get("x-paperboard-session"));
            if (url.endsWith("/v1/account") && sentHeaders.length === 1) return jsonResponse(accountFixture("sess-a", "acct-a"));
            if (url.endsWith("/v1/account") && sentHeaders.length === 2) return staleAccount.promise;
            if (url.endsWith("/v1/auth/device/deny") && sentHeaders.length === 3) return stale401.promise;
            if (url.endsWith("/v1/auth/passkey/login/verify")) return jsonResponse({ state: accountFixture("sess-b", "acct-b") });
            return jsonResponse({ ok: true });
        }) as typeof fetch;

        const api = createCloudApi({
            origin: "https://app.test",
            auth: { kind: "cookie" },
            onSignedOut: () => {
                signedOutCount++;
            },
        });

        await api.account(); // sess-a
        const inFlightA = api.account();
        const inFlight401 = api.deviceDeny("old").catch(() => "failed");

        // Switch to sess-b via loginVerify
        await api.loginVerify("chal-1", {
            id: "cred",
            rawId: "cred",
            type: "public-key",
            response: { clientDataJSON: "a", authenticatorData: "b", signature: "c", userHandle: null },
        });

        // Late responses from sess-a resolve after switch
        staleAccount.resolve(jsonResponse(accountFixture("sess-a", "acct-a")));
        await inFlightA;
        stale401.resolve(jsonResponse({ error: "unauthenticated" }, 401));
        await inFlight401;

        expect(signedOutCount).toBe(0);
        // Subsequent request must still carry sess-b, never sess-a
        await api.deviceDeny("after-switch");
        expect(sentHeaders[sentHeaders.length - 1]).toBe("sess-b");
    });
});
