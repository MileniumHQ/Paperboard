// Bots: each one a Discord application, Telegram bot or Slack app with its
// own token, commands and Blocks project, listed on the Bot Creator home
// screen. The panel config holds the list; each token is its own vault
// secret. Pure, so the service, the panel and their tests share one
// implementation.
import { readStoredCommands, type SlashCommandDefinition } from "./types";
import { defaultBotName, isPlatform, type Platform } from "./platforms";
import { t } from "./lang";
import { errorMessage } from "@mileniumhq/paperapi";
import type { BotSummary } from "./contract";
export type { BotSummary, BotsServiceState, DeleteBotResult } from "./contract";

export const PANEL_ID = "dev.paperboard.botcreator";
// 3: a bot names its platform. A Bot Creator from before would run a
// Telegram or Slack bot as a Discord one, so it refuses the list instead
export const BOTS_VERSION = 3;
/** more than this is not something one computer should run */
export const MAX_BOTS = 50;

export interface StoredBot {
    /** stable, never shown; doubles as the bot's project id in Blocks */
    id: string;
    platform: Platform;
    /** the bot's username on its platform, as of its last login */
    name: string;
    /** the bot's avatar URL, as of its last login; empty for the default */
    avatar: string;
    /** what the platform knows it by: a Discord application, a Telegram bot, a Slack app */
    applicationId: string;
    /** whether the bot goes online when Paperboard starts */
    enabled: boolean;
    commands: SlashCommandDefinition[];
    /** epoch ms */
    createdAt: number;
}

interface BotsConfig {
    version: number;
    bots: StoredBot[];
}

// the Blocks project id rule (papercrane PROJECT_ID_PATTERN)
const BOT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isBotId(id: unknown): id is string {
    return typeof id === "string" && BOT_ID.test(id);
}

export function createBotId(): string {
    return `b-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

const TOKEN_PREFIX = "bot-token.";
const NEW_TOKEN_PREFIX = "bot-token-new.";

/** The vault secret holding one bot's token. */
export function tokenName(botId: string): string {
    if (!isBotId(botId)) throw new Error(`"${botId}" is not a bot id`);
    return `${TOKEN_PREFIX}${botId}`;
}

/** Where the page leaves a bot's new token for the service to check; the saved one is replaced only once it has. */
export function newTokenName(botId: string): string {
    if (!isBotId(botId)) throw new Error(`"${botId}" is not a bot id`);
    return `${NEW_TOKEN_PREFIX}${botId}`;
}

/** The bot a vault secret is the token of ("token") or the unchecked new token of ("new"); null for any other secret. */
export function tokenOwner(name: string): { bot: string; kind: "token" | "new" } | null {
    for (const [prefix, kind] of [[TOKEN_PREFIX, "token"], [NEW_TOKEN_PREFIX, "new"]] as const) {
        const bot = name.startsWith(prefix) ? name.slice(prefix.length) : "";
        if (isBotId(bot)) return { bot, kind };
    }
    return null;
}

/** A bot's saved commands, or why they can't be read, naming whose they are. */
function readCommands(raw: unknown, platform: Platform, whose: string): SlashCommandDefinition[] {
    try {
        return readStoredCommands(raw, platform);
    } catch (err) {
        throw new Error(t("saved.whose", { whose, error: errorMessage(err) }));
    }
}

/** Reads one stored bot, refusing anything that is not one. */
function readStoredBot(raw: any, index: number): StoredBot {
    if (!raw || typeof raw !== "object" || !isBotId(raw.id)) {
        throw new Error(t("saved.damagedBot", { number: index + 1 }));
    }
    // every bot saved before Telegram and Slack is a Discord one
    const platform = raw.platform ?? "discord";
    if (!isPlatform(platform)) throw new Error(t("saved.unknownPlatform", { number: index + 1, platform: String(platform) }));
    return {
        id: raw.id,
        platform,
        name: typeof raw.name === "string" && raw.name.trim() ? raw.name : defaultBotName(platform),
        avatar: typeof raw.avatar === "string" ? raw.avatar : "",
        applicationId: typeof raw.applicationId === "string" ? raw.applicationId : "",
        enabled: raw.enabled !== false,
        commands: readCommands(raw.commands, platform, t("saved.whoseBot", { number: index + 1 })),
        createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    };
}

/**
 * Reads the saved config. Nothing saved, or a bot from before v0.3 that was
 * reset (`configured: false`), is no bots; one written by a newer Bot
 * Creator, a bot from before v0.3 still set up, or anything that is not a
 * bot list, is refused, so it is never written over.
 */
export function readBotsConfig(saved: unknown): BotsConfig {
    if (saved === null || saved === undefined) return { version: BOTS_VERSION, bots: [] };
    if (typeof saved !== "object" || Array.isArray(saved)) throw new Error(t("saved.listDamaged"));
    const config = saved as Record<string, any>;
    if (typeof config.version === "number" && config.version > BOTS_VERSION) {
        throw new Error(t("saved.newerVersion", { version: config.version }));
    }
    if (config.bots === undefined) {
        if (Object.keys(config).length === 0 || config.configured === false) return { version: BOTS_VERSION, bots: [] };
        if (config.configured === true) throw new Error(t("saved.beforeV03"));
        throw new Error(t("saved.listDamaged"));
    }
    if (!Array.isArray(config.bots)) throw new Error(t("saved.listDamaged"));
    const seen = new Set<string>();
    const bots = config.bots.map((raw: unknown, i: number) => {
        const bot = readStoredBot(raw, i);
        if (seen.has(bot.id)) throw new Error(t("saved.damagedBot", { number: i + 1 }));
        seen.add(bot.id);
        return bot;
    });
    return { version: BOTS_VERSION, bots };
}

/** Oldest first, the order bots were added in. */
export function byCreation(bots: readonly BotSummary[]): BotSummary[] {
    return [...bots].sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
}
