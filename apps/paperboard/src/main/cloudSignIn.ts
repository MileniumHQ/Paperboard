// Connecting a cloud backup location: an installed-app sign-in with PKCE and
// a loopback redirect, with Paperboard's own client so the service's screen
// asks for Paperboard. The browser comes back to a one-shot listener on
// 127.0.0.1 (loopbackRedirect.ts); the refresh token it yields goes from here
// to the daemon's vault and never passes through a renderer.
// Electron-free so it can be tested.
import * as crypto from "crypto";
import { logger } from "daemon/core/logger";
import type { CloudKind } from "../shared/cloudLocations";
import { listenForRedirect } from "./loopbackRedirect";
import { t } from "../shared/lang";

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export interface CloudService {
    /** as its sign-in is told about: "Google" */
    name: string;
    authUrl: string;
    tokenUrl: string;
    scope: string;
    /** what else its sign-in page is asked with */
    asks: Record<string, string>;
    /** where the browser comes back to; a service that only comes back to an address it was told of has its port */
    redirect: { host: "127.0.0.1" | "localhost"; port: number; pathname: string };
}

export const CLOUD_SERVICES: Record<CloudKind, CloudService> = {
    gdrive: {
        // strings: brand name
        name: "Google",
        authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        scope: "https://www.googleapis.com/auth/drive.file",
        asks: { access_type: "offline", prompt: "consent" },
        redirect: { host: "127.0.0.1", port: 0, pathname: "/callback" },
    },
    // Microsoft lets an app without a secret come back to any port of localhost
    onedrive: {
        // strings: brand name
        name: "Microsoft",
        authUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
        tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
        scope: "Files.ReadWrite.AppFolder offline_access",
        asks: { prompt: "select_account" },
        redirect: { host: "localhost", port: 0, pathname: "/" },
    },
    // Dropbox only comes back to the exact address in its app settings
    dropbox: {
        // strings: brand name
        name: "Dropbox",
        authUrl: "https://www.dropbox.com/oauth2/authorize",
        tokenUrl: "https://api.dropboxapi.com/oauth2/token",
        scope: "account_info.read files.metadata.read files.content.read files.content.write",
        asks: { token_access_type: "offline", force_reapprove: "true" },
        redirect: { host: "localhost", port: 45471, pathname: "/" },
    },
};

export interface CloudClient {
    clientId: string;
    /** Google's: it does not treat a Desktop app client's as confidential, since it ships inside the app */
    clientSecret?: string;
}

/** Paperboard's clients, built in from apps/paperboard/.env.local (gitignored);
 * null when the build has none for the service. */
export function paperboardClient(kind: CloudKind, env: Partial<ImportMetaEnv>): CloudClient | null {
    const key = (name: string) => {
        const value = env[`MAIN_VITE_${name}`];
        return typeof value === "string" ? value.trim() : "";
    };
    if (kind === "gdrive") {
        const [clientId, clientSecret] = [key("GOOGLE_CLIENT_ID"), key("GOOGLE_CLIENT_SECRET")];
        return clientId && clientSecret ? { clientId, clientSecret } : null;
    }
    const clientId = key(kind === "onedrive" ? "MICROSOFT_CLIENT_ID" : "DROPBOX_CLIENT_ID");
    return clientId ? { clientId } : null;
}

export interface CloudSignInDeps {
    /** shows the sign-in page in the user's browser */
    openExternal: (url: string) => Promise<void>;
    timeoutMs?: number;
    /** the page the browser lands on afterwards; the reason says why a
     * sign-in was not connected */
    page: (outcome: "connected" | "not-connected", reason?: string) => string;
}

const base64url = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// the sign-in waiting for the browser, if any: one at a time, and a newer
// one replaces it, since a tab the person closed never comes back to say so
let pending: { controller: AbortController; over: Promise<void> } | null = null;

/** Stops the sign-in waiting for the browser, if one is. It rejects as canceled. */
export function cancelCloudSignIn(): void {
    pending?.controller.abort();
}

/**
 * Signs in, exchanges the code for a refresh token, and hands the token to
 * `persist` (the daemon keeping it). Resolves with what persist resolves
 * with. Cancels the sign-in already waiting, if any. The browser tab is
 * answered last, with the real outcome: "connected" only once persist
 * succeeded, otherwise "not-connected" with the reason.
 */
export async function signInToCloud<T>(
    service: CloudService,
    client: CloudClient,
    deps: CloudSignInDeps,
    persist: (refreshToken: string) => Promise<T>,
): Promise<T> {
    const before = pending;
    before?.controller.abort();
    const controller = new AbortController();
    const over = Promise.withResolvers<void>();
    const mine = { controller, over: over.promise };
    pending = mine;
    const { redirect } = service;
    const verifier = base64url(crypto.randomBytes(32));
    const state = base64url(crypto.randomBytes(16));
    let tab: ((page: string) => Promise<void>) | null = null;
    try {
        // one that comes back to the same port needs the last one off it
        await before?.over;
        const listener = await listenForRedirect({
            port: redirect.port,
            pathname: redirect.pathname,
            accept: (requested) => requested.searchParams.get("state") === state,
            signal: controller.signal,
            timeoutMs: deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS,
        });
        try {
            const redirectUri = `http://${redirect.host}:${listener.port}${redirect.pathname}`;
            const auth = new URL(service.authUrl);
            auth.search = new URLSearchParams({
                client_id: client.clientId,
                redirect_uri: redirectUri,
                response_type: "code",
                scope: service.scope,
                ...service.asks,
                state,
                code_challenge: base64url(crypto.createHash("sha256").update(verifier).digest()),
                code_challenge_method: "S256",
            }).toString();
            await deps.openExternal(auth.toString());
            const caught = await listener.caught();
            tab = caught.answer;
            const code = caught.requested.searchParams.get("code");
            const error = caught.requested.searchParams.get("error");
            if (!code) throw new Error(error === "access_denied" ? t("cloudSignIn.denied", { service: service.name }) : error ? t("cloudSignIn.failed", { service: service.name, reason: error }) : t("cloudSignIn.noCode", { service: service.name }));

            const res = await fetch(service.tokenUrl, {
                method: "POST",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({
                    code,
                    client_id: client.clientId,
                    ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
                    redirect_uri: redirectUri,
                    grant_type: "authorization_code",
                    code_verifier: verifier,
                }),
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
            });
            const body = (await res.json().catch((err) => {
                logger.warn(`[backups] ${service.name}'s token answer was not JSON:`, err);
                return null;
            })) as { refresh_token?: unknown; error_description?: unknown; error?: unknown } | null;
            if (!body) throw new Error(t("cloudSignIn.unreadable", { service: service.name, status: res.status }));
            if (!res.ok) throw new Error(t("cloudSignIn.refused", { service: service.name, reason: String(body?.error_description ?? body?.error ?? `HTTP ${res.status}`) }));
            if (typeof body?.refresh_token !== "string") throw new Error(t("cloudSignIn.noOffline", { service: service.name }));
            const saved = await persist(body.refresh_token);
            await tab(deps.page("connected"));
            return saved;
        } catch (err) {
            await tab?.(deps.page("not-connected", (err as Error)?.message ?? String(err)));
            throw err;
        } finally {
            await listener.close();
        }
    } finally {
        over.resolve();
        if (pending === mine) pending = null;
    }
}
