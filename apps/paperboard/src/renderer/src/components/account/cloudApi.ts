// Paperboard Cloud's account API (/v1), as the Account menu, the desktop's
// sign-in and app.paperboard.dev call it. One client for every host: a
// browser on Cloud's origin is signed in by its cookie and names its session
// in X-Paperboard-Session; the desktop and phone apps carry a bearer token.
// Cloud answers in codes, never sentences: a failure is a CloudApiError with
// the code, said in the person's language by cloudErrorMessage
// (shared/cloudErrors.ts, which main says them with too).
import type {
    CloudAccountState,
    CloudPlanId,
    CloudSensitiveAction,
    WebAuthnAssertionPayload,
    WebAuthnRegistrationPayload,
} from "@mileniumhq/paperapi/cloud";
import {
    b64, bool, credentialId, decode, deviceApprovalInfo, id, int, list, object, oneOf, optional,
    readJsonResponse, reportedPasskeys, SENSITIVE_ACTIONS, text, untrusted, type Codec, type DeviceApproveRequest, type SignedMcpGrant, type UnlockRecord,
} from "@mileniumhq/paperapi/cloud/trust";
import { accountState, changedState, okAnswer, portalAnswer } from "../../../../shared/cloudAnswer";
import { billingUrl } from "../../../../shared/cloudConfig";
import { cloudErrorMessage, errorCode } from "../../../../shared/cloudErrors";

export class CloudApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
    ) {
        super(cloudErrorMessage(status, code));
        this.name = "CloudApiError";
    }
}

/** how a request proves who is asking */
export type CloudAuth =
    | { kind: "cookie" }
    | { kind: "bearer"; token: () => Promise<string | null> | string | null };

export interface CloudApiOptions {
    /** Cloud's origin, "" on Cloud's own pages */
    origin: string;
    auth: CloudAuth;
    /** the session ended or was revoked: a 401 saying "unauthenticated" */
    onSignedOut?: () => void;
}

const allow = list(credentialId, 64);
const registration = object({
    challengeId: text(128), nonce: id, rp: object({ id: text(253), name: text(128) }),
    user: object({ id: b64([1, 64]), name: text(320), displayName: text(320) }), exclude: allow,
});
const login = object({ challengeId: text(128), nonce: id, rpId: text(253) });
const reauth = object({ challengeId: text(128), nonce: id, action: oneOf(...SENSITIVE_ACTIONS), rpId: text(253), allow });
const consentAnswer = object({ redirectUrl: text(4096) });
export interface OAuthConsentRequest {
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge: string;
    signedGrant: SignedMcpGrant;
}

export type CloudApi = ReturnType<typeof createCloudApi>;

export function createCloudApi(options: CloudApiOptions) {
    // the cookie's session, named on each change so a page can't be driven by another site
    let sessionId: string | null = null;
    // one monotonic generation across every auth transition (sign in, sign out, switch):
    // answers from an older generation never overwrite the current session identity
    let generation = 0;

    const reset = () => {
        generation++;
        sessionId = null;
    };

    const commitSession = (gen: number, next: string): void => {
        if (gen !== generation) return;
        if (sessionId !== next) {
            generation++;
            sessionId = next;
        }
    };

    async function request<T>(
        codec: Codec<T>,
        method: string,
        path: string,
        body?: object,
        authOverride?: { sessionId?: string | null; token?: string | null },
    ): Promise<T> {
        const gen = generation;
        const current = sessionId;
        const sent: Record<string, string> = {};
        if (body !== undefined) sent["content-type"] = "application/json";
        if (options.auth.kind === "bearer") {
            const token = authOverride !== undefined ? authOverride.token : await options.auth.token();
            if (token) sent.authorization = `Bearer ${token}`;
        } else {
            const headerSession = authOverride !== undefined ? authOverride.sessionId : sessionId;
            if (headerSession) sent["x-paperboard-session"] = headerSession;
        }
        let response: Response;
        try {
            response = await fetch(`${options.origin}${path}`, {
                method, redirect: "manual", signal: AbortSignal.timeout(20_000),
                headers: sent,
                body: body === undefined ? undefined : JSON.stringify(body),
                credentials: options.auth.kind === "cookie" ? "same-origin" : "omit",
            });
        } catch {
            // quiet: the failure is the error thrown, said as being offline
            throw new CloudApiError(0, "offline");
        }
        const data = await readJsonResponse(response, 1024 * 1024).catch(() => {
            throw new CloudApiError(response.status, "unreadable");
        });
        if (!response.ok) {
            const code = errorCode(data);
            if (response.status === 401 && code === "unauthenticated" && gen === generation && current && current === sessionId) {
                reset();
                options.onSignedOut?.();
            }
            throw new CloudApiError(response.status, code);
        }
        try {
            return decode(codec, data);
        } catch {
            // quiet: never echo an untrusted field name in a user-visible error
            throw new CloudApiError(response.status, "unreadable");
        }
    }

    // every answer with the account's state names the session it is for; drop late answers from older generations
    const withState = async <T extends { state?: CloudAccountState }>(run: () => Promise<T>): Promise<T> => {
        const gen = generation;
        const got = await run();
        if (got.state) commitSession(gen, got.state.session.id);
        return got;
    };
    const state = (run: () => Promise<{ state: CloudAccountState }>) => withState(run).then((got) => got.state);

    return {
        origin: options.origin,
        generation: () => generation,
        reset,
        account: async () => {
            const gen = generation;
            const got = await request(accountState, "GET", "/v1/account");
            commitSession(gen, got.session.id);
            return got;
        },
        logout: async () => {
            const previousSession = sessionId;
            const pendingToken = options.auth.kind === "bearer" ? Promise.resolve(options.auth.token()) : null;
            // Clear local session identity before awaiting Cloud so a slow/failing logout never leaves it active.
            reset();
            const token = pendingToken ? await pendingToken : null;
            await request(okAnswer, "POST", "/v1/auth/logout", undefined, { sessionId: previousSession, token });
        },
        emailStart: (email: string, intent: "signup" | "recovery" | "change_email") =>
            request(object({ ok: bool, challengeId: text(128), expiresAt: int(0) }), "POST", "/v1/auth/email/start", { email, intent }),
        emailVerify: (challengeId: string, code: string, reauthToken?: string) =>
            withState(() => request(object({ signupToken: optional(id), email: optional(text(320)), state: optional(accountState) }), "POST", "/v1/auth/email/verify", { challengeId, code, reauthToken })),
        registerOptions: (body: { signupToken?: string; reauthToken?: string }) =>
            request(registration, "POST", "/v1/auth/passkey/register/options", body),
        registerVerify: (challengeId: string, name: string, payload: WebAuthnRegistrationPayload) =>
            state(() => request(changedState, "POST", "/v1/auth/passkey/register/verify", { challengeId, name, payload })),
        /** an email-code session adds a passkey; Cloud ends that session, and the passkey signs in like any other */
        recoveryPasskeyOptions: () => request(registration, "POST", "/v1/auth/recovery/passkey/options", {}),
        recoveryPasskeyVerify: async (challengeId: string, name: string, payload: WebAuthnRegistrationPayload) => {
            const gen = generation;
            const got = await request(okAnswer, "POST", "/v1/auth/recovery/passkey/verify", { challengeId, name, payload });
            if (gen === generation) reset();
            return got;
        },
        /** sign-in with a discoverable passkey, which says whose account it is */
        loginOptions: () => request(login, "POST", "/v1/auth/passkey/login/options", {}),
        loginVerify: (challengeId: string, payload: WebAuthnAssertionPayload) =>
            state(() => request(changedState, "POST", "/v1/auth/passkey/login/verify", { challengeId, payload })),
        reauthOptions: (action: CloudSensitiveAction) => request(reauth, "POST", "/v1/auth/reauth/options", { action }),
        reauthVerify: (challengeId: string, action: CloudSensitiveAction, payload: WebAuthnAssertionPayload) =>
            request(object({ reauthToken: id, expiresAt: int(0) }), "POST", "/v1/auth/reauth/verify", { challengeId, action, payload }),
        deviceInfo: (approvalId: string) => request(deviceApprovalInfo, "GET", `/v1/auth/device/info?approvalId=${encodeURIComponent(approvalId)}`),
        devicePasskeys: async (approvalId: string, credentialId: string) =>
            untrusted((await request(object({ passkeys: reportedPasskeys }), "POST", "/v1/auth/device/passkeys", { approvalId, credentialId })).passkeys),
        deviceApprove: (body: DeviceApproveRequest) => state(() => request(changedState, "POST", "/v1/auth/device/approve", body)),
        deviceDeny: (approvalId: string) => request(okAnswer, "POST", "/v1/auth/device/deny", { approvalId }),

        renamePasskey: (id: string, name: string) => state(() => request(changedState, "PATCH", `/v1/account/passkeys/${encodeURIComponent(id)}`, { name })),
        /** null when it was the passkey this session signed in with: Cloud signed it out */
        removePasskey: async (id: string, reauthToken: string): Promise<CloudAccountState | null> => {
            const gen = generation;
            const got = await withState(() => request(object({ ok: optional(bool), state: optional(accountState), sessionRevoked: optional(bool) }), "DELETE", `/v1/account/passkeys/${encodeURIComponent(id)}`, { reauthToken }));
            if (got.state) return got.state;
            if (!got.sessionRevoked) throw new CloudApiError(200, "unreadable");
            if (gen === generation) reset();
            return null;
        },
        renameSession: (id: string, name: string) => state(() => request(changedState, "PATCH", `/v1/account/sessions/${encodeURIComponent(id)}`, { name })),
        revokeSession: (id: string) => state(() => request(changedState, "DELETE", `/v1/account/sessions/${encodeURIComponent(id)}`)),
        revokeOtherSessions: (reauthToken: string) => state(() => request(changedState, "POST", "/v1/account/sessions/revoke-others", { reauthToken })),
        /** every browser has to unlock the account's computers with a passkey again, this one too */
        endBrowserAccess: (reauthToken: string) => request(okAnswer, "POST", "/v1/account/end-browser-access", { reauthToken }),
        /** what a touch unlock verified, for the account's other browsers (`recordUnlock`) */
        keepUnlock: (record: UnlockRecord) => request(okAnswer, "POST", "/v1/account/unlocks", { record }),
        deleteAccount: async (reauthToken: string) => {
            const gen = generation;
            const got = await request(okAnswer, "DELETE", "/v1/account", { reauthToken });
            if (gen === generation) reset();
            return got;
        },

        subscribe: (planId: CloudPlanId, revision: number) => state(() => request(changedState, "POST", "/v1/billing/subscribe", { planId, revision })),
        cancel: (revision: number) => state(() => request(changedState, "POST", "/v1/billing/cancel", { revision })),
        resume: (revision: number) => state(() => request(changedState, "POST", "/v1/billing/resume", { revision })),
        paymentPortal: async () => {
            const got = await request(portalAnswer, "POST", "/v1/billing/payment-portal");
            const url = billingUrl(got.url, [window.location.origin], "portal");
            if (!url) throw new CloudApiError(200, "unreadable");
            return url;
        },
        oauthConsent: (consent: OAuthConsentRequest) => request(consentAnswer, "POST", "/v1/oauth/consent", consent),
    };
}
