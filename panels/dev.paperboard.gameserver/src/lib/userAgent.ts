// Outbound requests to third-party APIs carry one identifying User-Agent.
// Modrinth requires a uniquely identifying agent and may block generic clients
// (docs.modrinth.com "User Agents"); PaperMC's downloads service requires the
// same and rejects generic agents. The version is set with the app's by
// apps/paperboard/scripts/sync-versions.ts.
import { errorCode } from "@mileniumhq/paperapi";
import { t } from "../lang";

export const PAPERBOARD_USER_AGENT =
    "MileniumHQ/Paperboard/0.5.0 (+https://paperboard.dev)";

/** the site a request goes to, as a person reads it */
function siteOf(input: RequestInfo | URL): string {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return URL.canParse(url) ? new URL(url).host : url;
}

/**
 * fetch with the Paperboard User-Agent unless the caller already set one. A
 * request that reaches no one ("ECONNREFUSED: Unable to connect. Is the
 * computer able to access the url?") says which site, and what to try; its
 * code stays on the error. A request called off is rethrown as it is.
 */
export async function apiFetch(
    input: RequestInfo | URL,
    init: RequestInit = {},
): Promise<Response> {
    const headers = new Headers(init.headers);
    if (!headers.has("User-Agent")) {
        headers.set("User-Agent", PAPERBOARD_USER_AGENT);
    }
    try {
        return await fetch(input, { ...init, headers });
    } catch (err) {
        if (init.signal?.aborted || (err instanceof Error && err.name === "AbortError")) throw err;
        const code = errorCode(err);
        throw Object.assign(
            new Error(code ? t("lib.userAgent.unreachableCode", { site: siteOf(input), code }) : t("lib.userAgent.unreachable", { site: siteOf(input) }), { cause: err }),
            code ? { code } : {},
        );
    }
}
