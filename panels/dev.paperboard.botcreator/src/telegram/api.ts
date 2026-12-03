// Which Telegram Bot API the bots talk to, and grammY, loaded the first
// time a Telegram bot needs it: a service with no Telegram bot never
// imports it. Types come from `import type`, values from loadGrammy().
import type { Api } from "grammy";
import { errorMessage } from "@mileniumhq/paperapi";

type Grammy = typeof import("grammy");

let loading: Promise<Grammy> | undefined;

/** grammY, imported once. A failed import rejects here, and the next call tries again. */
export function loadGrammy(): Promise<Grammy> {
    loading ??= import("grammy").catch((err) => {
        loading = undefined;
        throw err;
    });
    return loading;
}

/**
 * The Bot API root a bot calls. Unset, it is api.telegram.org.
 * BOTCREATOR_TELEGRAM_API names another (an http or https address), which
 * is how the panel's tests run bots against a Telegram on loopback.
 */
export function telegramApiRoot(env: Record<string, string | undefined> = process.env): string {
    const raw = env.BOTCREATOR_TELEGRAM_API;
    if (raw === undefined || raw === "") return "https://api.telegram.org";
    let url: URL;
    try {
        url = new URL(raw);
    } catch (err) {
        throw new Error(`BOTCREATOR_TELEGRAM_API is not a web address: "${raw}" (${errorMessage(err)})`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error(`BOTCREATOR_TELEGRAM_API must be an http or https address, not "${raw}"`);
    }
    return url.href.replace(/\/+$/, "");
}

/** How long a poll waits for updates before Telegram answers with none. */
export const POLL_SECONDS = 30;
// grammY waits 500 s by default: a call (a poll included) that hears
// nothing for this long is on a connection that died without closing
export const CALL_TIMEOUT_SECONDS = POLL_SECONDS + 15;

/** A Bot API client for `token`, with no polling. */
export async function tokenApi(token: string): Promise<Api> {
    const { Api } = await loadGrammy();
    return new Api(token, { apiRoot: telegramApiRoot(), timeoutSeconds: CALL_TIMEOUT_SECONDS });
}

export const CONFLICT_MESSAGE = "Another program is running this bot with the same token. Stop it, or reset the token in BotFather.";
const WEBHOOK_MESSAGE = "Another program gets this bot's messages through a webhook. Stop it and remove its webhook, or reset the token in BotFather.";
const REVOKED_MESSAGE = "Telegram doesn't accept this bot's token. It was mistyped, reset or revoked in BotFather.";

/** What the Bot API refused, as a person reads it; null when it isn't the Bot API's refusal. */
function apiRefusal(err: unknown): { code: number; description: string } | null {
    if (!err || typeof err !== "object" || (err as { name?: unknown }).name !== "GrammyError") return null;
    const { error_code: code, description } = err as { error_code?: unknown; description?: unknown };
    return typeof code === "number" ? { code, description: typeof description === "string" ? description : "" } : null;
}

/** Why a token can't run a bot (refused, or polled by another program); null for an error that can pass (the network). */
export function fatalReason(err: unknown): string | null {
    const refusal = apiRefusal(err);
    if (!refusal) return null;
    if (refusal.code === 401 || refusal.code === 404) return REVOKED_MESSAGE;
    if (refusal.code === 409) return /webhook/i.test(refusal.description) ? WEBHOOK_MESSAGE : CONFLICT_MESSAGE;
    return null;
}

// every Bot API address carries the token (…/bot123:AA…/getMe), and a
// network error's message can quote the address it failed to reach
const TOKEN_IN_TEXT = /\d{5,20}:[A-Za-z0-9_-]{30,}/g;

/** `text` with any bot token in it taken out, for a message a person or a log may see. */
export function withoutToken(text: string): string {
    return text.replace(TOKEN_IN_TEXT, "<token>");
}

/** A Bot API failure as a sentence: Telegram's own words, without grammY's wrapping, and never the token. */
export function telegramError(err: unknown): string {
    const fatal = fatalReason(err);
    if (fatal) return fatal;
    const refusal = apiRefusal(err);
    if (refusal) {
        let said = refusal.description.replace(/^(Bad Request|Forbidden|Conflict|Too Many Requests): /, "");
        // some refusals are a bare code (TOPIC_ID_INVALID): read it as words
        if (/^[A-Z][A-Z_]+$/.test(said)) said = said.replaceAll("_", " ").toLowerCase().replace(/\bid\b/g, "ID");
        return withoutToken(said ? said[0].toUpperCase() + said.slice(1) : `Telegram refused it (${refusal.code})`);
    }
    if (err && typeof err === "object" && (err as { name?: unknown }).name === "HttpError") {
        return withoutToken(`Telegram couldn't be reached: ${errorMessage((err as { error?: unknown }).error ?? err)}`);
    }
    return withoutToken(errorMessage(err));
}

/** Runs a Bot API call, throwing Telegram's words when it refuses. */
export async function telegramCall<T>(call: () => Promise<T>): Promise<T> {
    try {
        return await call();
    } catch (err) {
        throw new Error(telegramError(err));
    }
}
