// Which Slack the bots talk to, and Slack's clients, loaded the first time a
// Slack bot needs them: a service with no Slack bot never imports them.
// Types come from `import type`, values from loadSlack().
import { t } from "../lang";
import type { WebClient } from "@slack/web-api";
import { endpointsApi, errorMessage } from "@mileniumhq/paperapi";
import { PANEL_ID } from "../bots";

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

const SLACK_ORIGIN = "https://slack.com";

/**
 * The Web API base a bot's clients call, from the panel's "slack" endpoint,
 * with the slash Slack's clients want after it; Socket Mode's address comes
 * from that API, as from Slack. Asked each time a client is made, so a change
 * counts from the next one.
 */
export async function slackApiUrl(): Promise<string> {
    return `${await endpointsApi.get("slack", PANEL_ID)}/`;
}

/** The API's host when it isn't Slack's own (a test's Slack on loopback); null for Slack. */
async function otherSlack(): Promise<string | null> {
    const origin = new URL(await slackApiUrl()).origin;
    return origin === SLACK_ORIGIN ? null : origin;
}

/** Where people's and bots' pictures in Slack come from, or the other Slack's host. */
export async function slackAvatarHosts(): Promise<string[]> {
    const other = await otherSlack();
    return other ? [other] : ["https://avatars.slack-edge.com", "https://a.slack-edge.com", "https://secure.gravatar.com"];
}

/** Where Slack's response_url addresses point, or the other Slack's host: an interaction's answer goes nowhere else. */
export async function slackResponseOrigins(): Promise<string[]> {
    const other = await otherSlack();
    return other ? [other] : ["https://hooks.slack.com"];
}

/** A Web API client for `token`. A failed call is tried twice more, not for half an hour as by default. */
export async function slackWeb(token: string): Promise<WebClient> {
    const { WebClient, LogLevel } = await loadSlack();
    return new WebClient(token, { slackApiUrl: await slackApiUrl(), logLevel: LogLevel.ERROR, retryConfig: { retries: 2, factor: 2, minTimeout: 500 } });
}

// Slack's error codes a person may meet, in words
function refusal(code: string): string | undefined {
    switch (code) {
        case "invalid_auth":
            return t("slack.refusals.invalidAuth");
        case "not_authed":
            return t("slack.refusals.notAuthed");
        case "token_revoked":
            return t("slack.refusals.tokenRevoked");
        case "token_expired":
            return t("slack.refusals.tokenExpired");
        case "account_inactive":
            return t("slack.refusals.accountInactive");
        case "not_in_channel":
            return t("slack.refusals.notInChannel");
        case "channel_not_found":
            return t("slack.refusals.channelNotFound");
        case "user_not_found":
            return t("slack.refusals.userNotFound");
        case "message_not_found":
            return t("slack.refusals.messageNotFound");
        case "is_archived":
            return t("slack.refusals.isArchived");
        case "expired_trigger_id":
            return t("slack.refusals.expiredTriggerId");
        case "invalid_trigger_id":
            return t("slack.refusals.invalidTriggerId");
        case "name_taken":
            return t("slack.refusals.nameTaken");
        case "invalid_name_specials":
            return t("slack.refusals.invalidNameSpecials");
        case "invalid_name_maxlength":
            return t("slack.refusals.invalidNameMaxlength");
        case "already_in_channel":
            return t("slack.refusals.alreadyInChannel");
        case "cant_kick_self":
            return t("slack.refusals.cantKickSelf");
        case "cant_update_message":
            return t("slack.refusals.cantUpdateMessage");
        case "cant_delete_message":
            return t("slack.refusals.cantDeleteMessage");
        case "already_reacted":
            return t("slack.refusals.alreadyReacted");
        case "no_reaction":
            return t("slack.refusals.noReaction");
        case "invalid_name":
            return t("slack.refusals.invalidName");
        case "already_pinned":
            return t("slack.refusals.alreadyPinned");
        case "no_pin":
            return t("slack.refusals.noPin");
        case "time_in_past":
            return t("slack.refusals.timeInPast");
        case "time_too_far":
            return t("slack.refusals.timeTooFar");
    }
    return undefined;
}

/** Why a Slack token can't run its bot; null for an error that can pass (the network). */
export function fatalSlackReason(err: unknown): string | null {
    const code = (err as { data?: { error?: unknown } } | null)?.data?.error;
    return typeof code === "string" && ["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive"].includes(code) ? refusal(code)! : null;
}

/** A Slack failure as a sentence. */
export function slackError(err: unknown): string {
    const failure = (err ?? {}) as { code?: unknown; data?: { error?: unknown; needed?: unknown }; original?: unknown; statusCode?: unknown; retryAfter?: unknown };
    switch (failure.code) {
        case "slack_webapi_platform_error": {
            const code = String(failure.data?.error ?? "");
            if (code === "missing_scope") {
                return t("slack.apiErrors.missingScope", { scope: String(failure.data?.needed ?? "") });
            }
            return refusal(code) ?? t("slack.apiErrors.refused", { code });
        }
        case "slack_webapi_request_error":
            return t("platforms.unreachable", { platform: "Slack", error: errorMessage(failure.original ?? err) });
        case "slack_webapi_http_error":
            return t("slack.apiErrors.answered", { status: String(failure.statusCode) });
        case "slack_webapi_rate_limited_error":
            return t("slack.apiErrors.rateLimited", { seconds: String(failure.retryAfter) });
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
