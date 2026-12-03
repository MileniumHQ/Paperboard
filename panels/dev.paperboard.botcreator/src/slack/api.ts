// Which Slack the bots talk to, and Slack's clients, loaded the first time a
// Slack bot needs them: a service with no Slack bot never imports them.
// Types come from `import type`, values from loadSlack().
import type { WebClient } from "@slack/web-api";
import { errorMessage } from "@mileniumhq/paperapi";

interface SlackLibraries {
    SocketModeClient: typeof import("@slack/socket-mode").SocketModeClient;
    WebClient: typeof import("@slack/web-api").WebClient;
    LogLevel: typeof import("@slack/web-api").LogLevel;
}

let loading: Promise<SlackLibraries> | undefined;

/** Slack's Socket Mode and Web API clients, imported once. A failed import rejects here, and the next call tries again. */
export function loadSlack(): Promise<SlackLibraries> {
    loading ??= Promise.all([import("@slack/socket-mode"), import("@slack/web-api")]).then(
        ([socket, web]) => ({ SocketModeClient: socket.SocketModeClient, WebClient: web.WebClient, LogLevel: web.LogLevel }),
        (err) => {
            loading = undefined;
            throw err;
        },
    );
    return loading;
}

/** The test API when BOTCREATOR_SLACK_API names one; null for Slack itself. */
function testApi(env: Record<string, string | undefined>): URL | null {
    const raw = env.BOTCREATOR_SLACK_API;
    if (raw === undefined || raw === "") return null;
    let url: URL;
    try {
        url = new URL(raw);
    } catch (err) {
        throw new Error(`BOTCREATOR_SLACK_API is not a web address: "${raw}" (${errorMessage(err)})`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`BOTCREATOR_SLACK_API must be an http or https address, not "${raw}"`);
    if (!url.pathname.endsWith("/")) throw new Error(`BOTCREATOR_SLACK_API must end with a slash, as https://slack.com/api/ does, not "${raw}"`);
    return url;
}

/**
 * The Web API base a bot's clients call. Unset, it is slack.com/api/.
 * BOTCREATOR_SLACK_API names another, ending in /api/, which is how the
 * panel's tests run bots against a Slack on loopback; Socket Mode's
 * address comes from that API, as from Slack.
 */
export function slackApiUrl(env: Record<string, string | undefined> = process.env): string {
    return testApi(env)?.href ?? "https://slack.com/api/";
}

/** Where people's and bots' pictures in Slack come from, or the test Slack's origin. */
export function slackAvatarHosts(env: Record<string, string | undefined> = process.env): string[] {
    const test = testApi(env);
    return test ? [test.origin] : ["https://avatars.slack-edge.com", "https://a.slack-edge.com", "https://secure.gravatar.com"];
}

/** Where Slack's response_url addresses point, or the test Slack's origin: an interaction's answer goes nowhere else. */
export function slackResponseOrigins(env: Record<string, string | undefined> = process.env): string[] {
    const test = testApi(env);
    return test ? [test.origin] : ["https://hooks.slack.com"];
}

/** A Web API client for `token`. A failed call is tried twice more, not for half an hour as by default. */
export async function slackWeb(token: string): Promise<WebClient> {
    const { WebClient, LogLevel } = await loadSlack();
    return new WebClient(token, { slackApiUrl: slackApiUrl(), logLevel: LogLevel.ERROR, retryConfig: { retries: 2, factor: 2, minTimeout: 500 } });
}

// Slack's error codes a person may meet, in words
const REFUSALS: Record<string, string> = {
    invalid_auth: "Slack doesn't accept this token. It was mistyped, or the app was reinstalled or removed",
    not_authed: "Slack didn't get a token",
    token_revoked: "This token was revoked in Slack",
    token_expired: "This token expired. Turn off token rotation in the Slack app's OAuth & Permissions",
    account_inactive: "The Slack app was removed from its workspace",
    not_in_channel: "The bot isn't in that channel. Invite it with /invite first",
    channel_not_found: "Slack can't find that channel, or the bot can't see it",
    user_not_found: "Slack can't find that user",
    message_not_found: "Slack can't find that message",
    is_archived: "That channel is archived",
    expired_trigger_id: "Slack only lets a modal open within 3 seconds of what started it, and those passed",
    invalid_trigger_id: "Slack doesn't know that interaction",
    name_taken: "A channel already has that name",
    invalid_name_specials: "Channel names are lowercase letters, numbers, hyphens and underscores",
    invalid_name_maxlength: "Channel names are at most 80 characters",
    already_in_channel: "They're already in that channel",
    cant_kick_self: "The bot can't remove itself. Leave the channel instead",
    cant_update_message: "The bot can only edit its own messages",
    cant_delete_message: "The bot can only delete its own messages",
    already_reacted: "The bot already reacted with that emoji",
    no_reaction: "The bot hasn't reacted with that emoji",
    invalid_name: "Slack doesn't know that emoji",
    already_pinned: "That message is already pinned",
    no_pin: "That message isn't pinned",
    time_in_past: "That time has already passed",
    time_too_far: "Slack schedules messages at most 120 days ahead",
};

/** Why a Slack token can't run its bot; null for an error that can pass (the network). */
export function fatalSlackReason(err: unknown): string | null {
    const code = (err as { data?: { error?: unknown } } | null)?.data?.error;
    return typeof code === "string" && ["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive"].includes(code) ? REFUSALS[code]! : null;
}

/** A Slack failure as a sentence. */
export function slackError(err: unknown): string {
    const failure = (err ?? {}) as { code?: unknown; data?: { error?: unknown; needed?: unknown }; original?: unknown; statusCode?: unknown; retryAfter?: unknown };
    switch (failure.code) {
        case "slack_webapi_platform_error": {
            const code = String(failure.data?.error ?? "");
            if (code === "missing_scope") {
                return `The Slack app is missing the ${String(failure.data?.needed ?? "")} scope. Add it in the app's OAuth & Permissions, then reinstall the app`;
            }
            return REFUSALS[code] ?? `Slack refused it: ${code}`;
        }
        case "slack_webapi_request_error":
            return `Slack couldn't be reached: ${errorMessage(failure.original ?? err)}`;
        case "slack_webapi_http_error":
            return `Slack answered ${String(failure.statusCode)}`;
        case "slack_webapi_rate_limited_error":
            return `Slack is rate limiting the bot; try again in ${String(failure.retryAfter)} seconds`;
    }
    return errorMessage(err);
}

/** Runs a Slack call, throwing Slack's refusal in words. */
export async function slackCall<T>(call: () => Promise<T>): Promise<T> {
    try {
        return await call();
    } catch (err) {
        throw new Error(slackError(err));
    }
}
