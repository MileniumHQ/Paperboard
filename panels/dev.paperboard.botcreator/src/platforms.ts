// The chat platforms a bot can be made for, and what each one's credential
// says about the bot before anyone asks the platform. Pure, so the page,
// the service and their tests share one reading of a token.
import { t } from "./lang";

export const PLATFORMS = ["discord", "telegram", "slack"] as const;
export type Platform = (typeof PLATFORMS)[number];

export function isPlatform(value: unknown): value is Platform {
    return typeof value === "string" && (PLATFORMS as readonly string[]).includes(value);
}

interface PlatformInfo {
    name: string;
}

export const PLATFORM_INFO: Record<Platform, PlatformInfo> = {
    discord: { name: "Discord" },
    telegram: { name: "Telegram" },
    slack: { name: "Slack" },
};

/** What a new bot is called until it has logged in once. */
export function defaultBotName(platform: Platform): string {
    return t("platforms.botName", { platform: PLATFORM_INFO[platform].name });
}

/** Where a bot is, as a count says it ("3 servers"); null when the platform can't list them. */
export function placeCount(platform: Platform, n: number): string | null {
    switch (platform) {
        case "discord":
            return t("platforms.discord.places", { count: n });
        case "slack":
            return t("platforms.slack.places", { count: n });
        case "telegram":
            return null;
    }
}

/** What a bot's places are called, without the count ("servers"); null when the platform can't list them. */
export function placeNoun(platform: Platform, n: number): string | null {
    switch (platform) {
        case "discord":
            return t("platforms.discord.placeNoun", { count: n });
        case "slack":
            return t("platforms.slack.placeNoun", { count: n });
        case "telegram":
            return null;
    }
}

// ─── credentials ────────────────────────────────────────────────────────────

/** A Discord bot token's first part is its application's id in base64. */
export function discordApplicationId(token: string): string | null {
    const clean = token.trim().replace(/^Bot\s+/i, "");
    const parts = clean.split(".");
    if (parts.length !== 3 || parts.some((part) => !part)) return null;
    try {
        let b64 = parts[0].replace(/-/g, "+").replace(/_/g, "/");
        while (b64.length % 4 !== 0) b64 += "=";
        const decoded = atob(b64);
        return /^\d{17,21}$/.test(decoded) ? decoded : null;
    } catch {
        // quiet: text that isn't base64 isn't a token, which the caller says
        return null;
    }
}

/** BotFather's tokens are the bot's numeric id, a colon, and its secret. */
const TELEGRAM_TOKEN = /^(\d{5,20}):[A-Za-z0-9_-]{30,}$/;

export function telegramBotId(token: string): string | null {
    return TELEGRAM_TOKEN.exec(token.trim())?.[1] ?? null;
}

/** A Slack app-level token names its app: xapp-1-A0123456789-… */
const SLACK_APP_TOKEN = /^xapp-\d+-(A[A-Z0-9]{6,})-\d+-[a-f0-9]{16,}$/;
const SLACK_BOT_TOKEN = /^xoxb-[0-9A-Za-z-]{20,}$/;

export interface SlackTokens {
    /** xapp-…: opens the Socket Mode connection */
    app: string;
    /** xoxb-…: what the bot says and does with */
    bot: string;
}

export function slackAppId(appToken: string): string | null {
    return SLACK_APP_TOKEN.exec(appToken.trim())?.[1] ?? null;
}

export function isSlackBotToken(token: string): boolean {
    return SLACK_BOT_TOKEN.test(token.trim());
}

/** A Slack bot's two tokens as the one vault secret its bot keeps. */
export function slackCredential(tokens: SlackTokens): string {
    return JSON.stringify({ app: tokens.app.trim(), bot: tokens.bot.trim() });
}

/** A Slack bot's saved secret, or why it isn't one. */
export function readSlackCredential(credential: string): SlackTokens {
    let parsed: unknown;
    try {
        parsed = JSON.parse(credential);
    } catch (err) {
        throw new Error(t("platforms.slackCredential.damagedBecause", { error: err instanceof Error ? err.message : String(err) }));
    }
    const tokens = parsed as Partial<SlackTokens> | null;
    if (!tokens || typeof tokens.app !== "string" || typeof tokens.bot !== "string") throw new Error(t("platforms.slackCredential.damaged"));
    if (!slackAppId(tokens.app)) throw new Error(t("platforms.slackCredential.notAppToken"));
    if (!isSlackBotToken(tokens.bot)) throw new Error(t("platforms.slackCredential.notBotToken"));
    return { app: tokens.app, bot: tokens.bot };
}

/**
 * The id a credential names: a Discord application, a Telegram bot, a
 * Slack app. Read from the credential alone, never checked with the
 * platform: null when it isn't one of that platform's.
 */
export function credentialId(platform: Platform, credential: string): string | null {
    switch (platform) {
        case "discord":
            return discordApplicationId(credential);
        case "telegram":
            return telegramBotId(credential);
        case "slack":
            try {
                return slackAppId(readSlackCredential(credential).app);
            } catch {
                // quiet: a credential that isn't Slack's names no app, which the caller says
                return null;
            }
    }
}
