// Paperboard Cloud's account API (/v1), as the Account menu, the desktop's
// sign-in and app.paperboard.dev call it. One client for every host: a
// browser on Cloud's origin is signed in by its cookie and names its session
// in X-Paperboard-Session; the desktop and phone apps carry a bearer token.
// Cloud answers in codes, never sentences: a failure is a CloudApiError with
// the code, said in the person's language by cloudErrorMessage.
import type {
    CloudAccountState,
    CloudComputer,
    CloudDeviceApprovalPoll,
    CloudDeviceApprovalStart,
    CloudPlan,
    CloudPlanId,
    CloudSensitiveAction,
    CloudSubscriptionQuote,
    McpGrantSummary,
    McpScope,
    McpSignedGrant,
    WebAuthnAssertionPayload,
    WebAuthnRegistrationPayload,
} from "@mileniumhq/paperapi/cloud";
import { t } from "../../../../shared/lang";

export class CloudApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
    ) {
        super(cloudErrorMessage(status, code));
        this.name = "CloudApiError";
    }
}

/** a code Cloud answers with, in the person's language */
export function cloudErrorMessage(status: number, code: string): string {
    switch (code) {
        case "offline":
            return t("account.errors.offline");
        case "unauthorized":
        case "session_expired":
            return t("account.errors.signedOut");
        case "reauth_required":
        case "reauth_invalid":
            return t("account.errors.reauth");
        case "stale_revision":
        case "conflict":
            return t("account.errors.stale");
        case "last_passkey":
            return t("account.errors.lastPasskey");
        case "invalid_code":
        case "code_expired":
            return t("account.errors.badCode");
        case "user_code_mismatch":
            return t("account.errors.codeMismatch");
        case "rate_limited":
            return t("account.errors.rateLimited");
        case "recovery_session":
            return t("account.errors.recovery");
        default:
            return t("account.errors.unknown", { status, code });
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
    /** the session ended or was revoked: a 401 */
    onSignedOut?: () => void;
}

type Json = Record<string, unknown>;

export interface EmailVerifyAnswer {
    signupToken?: string;
    email?: string;
    state?: CloudAccountState;
}

export interface WebAuthnCreationOptionsJSON {
    challenge: string;
    rp: { id?: string; name: string };
    user: { id: string; name: string; displayName: string };
    pubKeyCredParams: { type: "public-key"; alg: number }[];
    timeout?: number;
    excludeCredentials?: { id: string; type: "public-key"; transports?: string[] }[];
    authenticatorSelection?: { residentKey?: string; requireResidentKey?: boolean; userVerification?: string; authenticatorAttachment?: string };
    attestation?: string;
}

export interface WebAuthnRequestOptionsJSON {
    challenge: string;
    rpId?: string;
    timeout?: number;
    allowCredentials?: { id: string; type: "public-key"; transports?: string[] }[];
    userVerification?: string;
}

export interface OAuthConsentRequest {
    /** optional fresh passkey check for approve_mcp (otherwise grant.webauthn itself proves fresh user verification) */
    reauthToken?: string;
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge: string;
    scopes: McpScope[];
    computerIds: string[];
    expiresInDays: number;
    grant: McpSignedGrant;
}

export type CloudApi = ReturnType<typeof createCloudApi>;

export function createCloudApi(options: CloudApiOptions) {
    // the cookie's session, named on each change so a page can't be driven by another site
    let sessionId: string | null = null;

    async function request<T>(method: string, path: string, body?: Json, headers: Record<string, string> = {}): Promise<T> {
        const sent: Record<string, string> = { ...headers };
        if (body !== undefined) sent["content-type"] = "application/json";
        if (options.auth.kind === "bearer") {
            const token = await options.auth.token();
            if (token) sent.authorization = `Bearer ${token}`;
        } else if (sessionId) {
            sent["x-paperboard-session"] = sessionId;
        }
        let response: Response;
        try {
            response = await fetch(`${options.origin}${path}`, {
                method,
                headers: sent,
                body: body === undefined ? undefined : JSON.stringify(body),
                credentials: options.auth.kind === "cookie" ? "same-origin" : "omit",
            });
        } catch {
            // quiet: the failure is the error thrown, said as being offline
            throw new CloudApiError(0, "offline");
        }
        // quiet: a body that isn't JSON is said by its status below
        const data = (await response.json().catch(() => null)) as (Json & { error?: string }) | null;
        if (!response.ok) {
            if (response.status === 401) options.onSignedOut?.();
            throw new CloudApiError(response.status, typeof data?.error === "string" ? data.error : `http_${response.status}`);
        }
        if (data === null) throw new CloudApiError(response.status, "unreadable");
        return data as T;
    }

    // every answer with the account's state names the session it is for
    const withState = async <T extends { state?: CloudAccountState }>(answer: Promise<T>): Promise<T> => {
        const got = await answer;
        if (got.state) sessionId = got.state.session.id;
        return got;
    };
    const state = (answer: Promise<{ state: CloudAccountState }>) => withState(answer).then((got) => got.state);

    return {
        origin: options.origin,

        account: () =>
            request<CloudAccountState>("GET", "/v1/account").then((got) => {
                sessionId = got.session.id;
                return got;
            }),
        logout: () => request<{ ok: true }>("POST", "/v1/auth/logout").then(() => void (sessionId = null)),

        emailStart: (email: string, intent: "signup" | "recovery" | "change_email") =>
            request<{ ok: true; challengeId: string; expiresAt: number }>("POST", "/v1/auth/email/start", { email, intent }),
        emailVerify: (challengeId: string, code: string, reauthToken?: string) =>
            withState(request<EmailVerifyAnswer>("POST", "/v1/auth/email/verify", { challengeId, code, ...(reauthToken ? { reauthToken } : {}) })),

        registerOptions: (body: { signupToken?: string; reauthToken?: string; name?: string }) =>
            request<{ challengeId: string; options: WebAuthnCreationOptionsJSON }>("POST", "/v1/auth/passkey/register/options", body),
        registerVerify: (challengeId: string, name: string, payload: WebAuthnRegistrationPayload) =>
            state(request("POST", "/v1/auth/passkey/register/verify", { challengeId, name, payload: payload as unknown as Json })),
        loginOptions: (email?: string) =>
            request<{ challengeId: string; options: WebAuthnRequestOptionsJSON }>("POST", "/v1/auth/passkey/login/options", email ? { email } : {}),
        loginVerify: (challengeId: string, payload: WebAuthnAssertionPayload) =>
            state(request("POST", "/v1/auth/passkey/login/verify", { challengeId, payload: payload as unknown as Json })),
        reauthOptions: (action: CloudSensitiveAction) =>
            request<{ challengeId: string; options: WebAuthnRequestOptionsJSON }>("POST", "/v1/auth/reauth/options", { action }),
        reauthVerify: (challengeId: string, action: CloudSensitiveAction, payload: WebAuthnAssertionPayload) =>
            request<{ reauthToken: string; expiresAt: number }>("POST", "/v1/auth/reauth/verify", { challengeId, action, payload: payload as unknown as Json }),

        deviceStart: (deviceName: string, kind: "desktop" | "mobile") =>
            request<CloudDeviceApprovalStart>("POST", "/v1/auth/device/start", { deviceName, kind }),
        devicePoll: (approvalId: string, pollToken: string) =>
            request<CloudDeviceApprovalPoll>("GET", `/v1/auth/device/poll?approvalId=${encodeURIComponent(approvalId)}`, undefined, { "x-poll-token": pollToken }),
        deviceInfo: (approvalId: string) =>
            request<{ approvalId: string; deviceName: string; kind: "desktop" | "mobile"; userCode: string; expiresAt: number }>(
                "GET",
                `/v1/auth/device/info?approvalId=${encodeURIComponent(approvalId)}`,
            ),
        deviceApprove: (approvalId: string, userCode: string, approve: boolean) =>
            request<{ ok: true }>("POST", "/v1/auth/device/approve", { approvalId, userCode, approve }),

        renamePasskey: (id: string, name: string) => state(request("PATCH", `/v1/account/passkeys/${encodeURIComponent(id)}`, { name })),
        removePasskey: (id: string, reauthToken: string) => state(request("DELETE", `/v1/account/passkeys/${encodeURIComponent(id)}`, { reauthToken })),
        renameSession: (id: string, name: string) => state(request("PATCH", `/v1/account/sessions/${encodeURIComponent(id)}`, { name })),
        revokeSession: (id: string) => state(request("DELETE", `/v1/account/sessions/${encodeURIComponent(id)}`)),
        revokeOtherSessions: (reauthToken: string) => state(request("POST", "/v1/account/sessions/revoke-others", { reauthToken })),
        deleteAccount: (reauthToken: string) => request<{ ok: true }>("DELETE", "/v1/account", { reauthToken }),

        plans: () => request<{ plans: CloudPlan[] }>("GET", "/v1/billing/plans").then((got) => got.plans),
        quote: (planId: CloudPlanId) => request<CloudSubscriptionQuote>("POST", "/v1/billing/quote", { planId }),
        subscribe: (planId: CloudPlanId, revision: number) => state(request("POST", "/v1/billing/subscribe", { planId, revision })),
        cancel: (revision: number, immediate: boolean) => state(request("POST", "/v1/billing/cancel", { revision, immediate })),
        resume: (revision: number) => state(request("POST", "/v1/billing/resume", { revision })),
        paymentPortal: () => request<{ url: string }>("POST", "/v1/billing/payment-portal").then((got) => got.url),

        computers: () => request<{ computers: CloudComputer[] }>("GET", "/v1/computers").then((got) => got.computers),
        unlinkComputer: (id: string) => request<{ ok: true }>("DELETE", `/v1/computers/${encodeURIComponent(id)}`),

        mcpGrants: () => request<{ grants: McpGrantSummary[] }>("GET", "/v1/mcp/grants").then((got) => got.grants),
        revokeMcpGrant: (id: string) => request<{ ok: true }>("DELETE", `/v1/mcp/grants/${encodeURIComponent(id)}`),
        oauthConsent: (consent: OAuthConsentRequest) => request<{ redirectUrl: string }>("POST", "/v1/oauth/consent", consent as unknown as Json),
    };
}
