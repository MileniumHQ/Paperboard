// Whether a failed login is one that passes on its own: the platform couldn't
// be reached (the network dropped, a name didn't resolve, a connection was
// reset). A refused token never is, so a bot is never logged in again and
// again with a token its platform said no to.

/** what Node, undici and the platforms' clients call a connection that failed on the way */
const NETWORK_CODES = new Set([
    "ECONNRESET",
    "ECONNREFUSED",
    "ECONNABORTED",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ETIMEDOUT",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "ENETDOWN",
    "EPIPE",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_SOCKET",
    // the Slack Web API's own name for a request that never got an answer
    "slack_webapi_request_error",
]);

/** True when `err`, or what it wraps (cause, error, original), is the network failing rather than a refusal. */
export function couldntReach(err: unknown): boolean {
    const seen = new Set<unknown>();
    let at: unknown = err;
    while (at && typeof at === "object" && !seen.has(at)) {
        seen.add(at);
        const { code, name } = at as { code?: unknown; name?: unknown };
        if (typeof code === "string" && NETWORK_CODES.has(code)) return true;
        // grammY's failed request, before any answer from Telegram
        if (name === "HttpError") return true;
        const wrapped = at as { cause?: unknown; error?: unknown; original?: unknown };
        at = wrapped.cause ?? wrapped.error ?? wrapped.original;
    }
    return false;
}
