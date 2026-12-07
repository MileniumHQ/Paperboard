import { errorMessage } from "@mileniumhq/paperapi";
import type { Platform } from "./platforms";
export type { CommandMutationResult, DiscordChannelKind, GuildChannel, GuildDetail, GuildSummary, Health, MemberSummary, SlashCommandDefinition, SlashCommandOption } from "./contract";
import type { DiscordChannelKind, SlashCommandDefinition, SlashCommandOption } from "./contract";

// shared with the service's ring buffer so the UI subscription caps
// recent messages with the exact same bound (one invariant, one number)
export const RECENT_MESSAGE_CAP = 10;

/** "1 server", "1,200 servers" */
export function count(n: number, noun: string): string {
    return `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
}

// chronological append that drops the oldest entry past the cap — the
// same semantics as the service-side recent-message buffer
export function appendCapped<T>(list: T[], item: T, cap: number = RECENT_MESSAGE_CAP): T[] {
    const next = [...list, item];
    return next.length > cap ? next.slice(next.length - cap) : next;
}

// ---------------------------------------------------------------------------
// slash commands
// ---------------------------------------------------------------------------

// "global" registers with Discord application-wide; any other value is a
// guild id, which registers instantly in that server (global commands can
// take up to an hour to propagate, so per-guild is the useful default for
// testing a bot).
export const GLOBAL_SCOPE = "global";

// Discord's per-scope hard limits: 100 application commands globally and
// 100 per guild. Bounded at the boundary so stored config can never ask
// Discord for more than it will accept.
export const MAX_COMMANDS_PER_SCOPE = 100;

// command names: 1-32 chars of a-z, 0-9 and _, and - too on Discord and
// Slack (Telegram's BotFather refuses a hyphen)
const COMMAND_NAME_PATTERN: Record<Platform, RegExp> = {
    discord: /^[a-z0-9_-]{1,32}$/,
    telegram: /^[a-z0-9_]{1,32}$/,
    slack: /^[a-z0-9_-]{1,32}$/,
};
export const COMMAND_DESCRIPTION_MAX_LENGTH = 100;
export const SNOWFLAKE_PATTERN = /^\d{17,21}$/;

// interaction tokens live 15 minutes; a pending interaction is kept that long
// (an answered one can still be followed up or edited) and then dropped. The
// cap bounds a burst: past it the oldest is evicted
export const INTERACTION_TTL_MS = 15 * 60 * 1000;
export const PENDING_INTERACTION_CAP = 500;

// guild member fetch page size — the explorer never pulls more than one page
export const MEMBER_SEARCH_LIMIT = 25;

// Discord application-command option types this panel supports, in the
// order they should appear in a type picker
export const COMMAND_OPTION_TYPES = [
    "string",
    "integer",
    "number",
    "boolean",
    "user",
    "channel",
    "role",
    "mentionable",
] as const;
export type CommandOptionType = (typeof COMMAND_OPTION_TYPES)[number];

export const COMMAND_OPTION_TYPE_ICONS: Record<CommandOptionType, string> = {
    string: "text_fields",
    integer: "numbers",
    number: "numbers",
    boolean: "toggle_on",
    user: "person",
    channel: "tag",
    role: "badge",
    mentionable: "group",
};

export const COMMAND_OPTION_TYPE_LABELS: Record<CommandOptionType, string> = {
    string: "Text",
    integer: "Integer",
    number: "Number",
    boolean: "True / False",
    user: "User",
    channel: "Channel",
    role: "Role",
    mentionable: "User or Role",
};

// Discord's hard cap per command; enforced at the boundary so stored config
// can never ask for more than the API accepts
export const MAX_COMMAND_OPTIONS = 25;

function isCommandOptionType(value: unknown): value is CommandOptionType {
    return (
        typeof value === "string" &&
        (COMMAND_OPTION_TYPES as readonly string[]).includes(value)
    );
}

// a name as it is typed in Discord: a leading slash is stripped and the
// case folded, since Discord names are lowercase, so "/Ping" is "ping"
// wherever the name is used (the form, Blocks, the saved list)
export function normalizeCommandName(name: string): string {
    return name.trim().replace(/^\/+/, "").toLowerCase();
}

// per-field rules live here so the service and the UI's input validation
// cannot drift: the UI marks a field invalid with the same predicate the
// service uses to reject it
export function isCommandNameValid(name: string, platform: Platform): boolean {
    return COMMAND_NAME_PATTERN[platform].test(normalizeCommandName(name));
}

export function isCommandDescriptionValid(description: string): boolean {
    const trimmed = description.trim();
    return (
        trimmed.length > 0 && trimmed.length <= COMMAND_DESCRIPTION_MAX_LENGTH
    );
}

export function hasDuplicateOptionName(
    all: { name: string }[],
    name: string,
): boolean {
    const trimmed = name.trim();
    return all.filter((option) => option.name.trim() === trimmed).length > 1;
}

// Discord rejects a required option once an optional one has appeared before it
export function isOptionOrderValid(
    all: { required: boolean }[],
    index: number,
): boolean {
    return !(
        all[index]?.required && all.slice(0, index).some((option) => !option.required)
    );
}

/** null when valid, otherwise the sentence to show under the parameter's name. */
export function describeOptionNameProblem(name: string, all: { name: string }[]): string | null {
    if (!name.trim()) return "A parameter name is required.";
    if (!isCommandNameValid(name, "discord")) {
        return "Parameter names are 1–32 lowercase characters: letters, numbers, hyphens and underscores.";
    }
    if (hasDuplicateOptionName(all, name)) return "Parameter names must be unique.";
    return null;
}

/** null when valid, otherwise the sentence to show under the parameter's description. */
export function describeOptionDescriptionProblem(description: string): string | null {
    if (!description.trim()) return "A parameter description is required.";
    if (!isCommandDescriptionValid(description)) {
        return `Descriptions are ${COMMAND_DESCRIPTION_MAX_LENGTH} characters or fewer.`;
    }
    return null;
}

/** null when valid, otherwise the sentence to show the user. */
export function describeCommandOptionProblem(
    option: { name: string; description: string; type: string; required: boolean },
    all: { name: string; required: boolean }[],
    index: number,
): string | null {
    if (!isCommandOptionType(option.type)) {
        return "Pick a parameter type.";
    }
    const problem = describeOptionNameProblem(option.name, all) ?? describeOptionDescriptionProblem(option.description);
    if (problem) return problem;
    if (!isOptionOrderValid(all, index)) {
        return "Required parameters must come before optional ones.";
    }
    return null;
}

/**
 * One trigger per command, keyed by scope and name rather than the command's
 * uuid: deleting and recreating a command in the same scope keeps existing
 * flows bound to it.
 */
export function commandTriggerId(command: {
    scope: string;
    name: string;
}): string {
    return `command:${command.scope}:${command.name}`;
}

/**
 * Discord resolves a guild command over a same-named global one, so the
 * interaction handler must do the same when picking which trigger to fire.
 */
export function findCommandForInteraction(
    commands: SlashCommandDefinition[],
    commandName: string,
    guildId: string | null,
): SlashCommandDefinition | undefined {
    if (guildId) {
        const scoped = commands.find(
            (command) => command.scope === guildId && command.name === commandName,
        );
        if (scoped) return scoped;
    }
    return commands.find(
        (command) => command.scope === GLOBAL_SCOPE && command.name === commandName,
    );
}

/** null when valid, otherwise the sentence to show under the command's name. */
export function describeCommandNameProblem(name: string, platform: Platform): string | null {
    if (!normalizeCommandName(name)) return "A command name is required.";
    if (!isCommandNameValid(name, platform)) {
        return platform === "telegram"
            ? "Names are 1–32 lowercase characters: letters, numbers and underscores."
            : "Names are 1–32 lowercase characters: letters, numbers, hyphens and underscores.";
    }
    return null;
}

/** null when valid, otherwise the sentence to show under the command's description. */
export function describeCommandDescriptionProblem(description: string): string | null {
    if (!description.trim()) return "A description is required.";
    if (!isCommandDescriptionValid(description)) {
        return `Descriptions are ${COMMAND_DESCRIPTION_MAX_LENGTH} characters or fewer.`;
    }
    return null;
}

/** null when valid, otherwise the sentence to show the user. */
export function describeCommandProblem(input: {
    name: string;
    description: string;
}, platform: Platform): string | null {
    return describeCommandNameProblem(input.name, platform) ?? describeCommandDescriptionProblem(input.description);
}

function readStoredOptions(raw: unknown): SlashCommandOption[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new Error("its options are not a list");
    if (raw.length > MAX_COMMAND_OPTIONS) throw new Error(`it has more than Discord's ${MAX_COMMAND_OPTIONS} options`);
    const candidates = raw.map((entry: unknown, index): SlashCommandOption => {
        const option = (entry && typeof entry === "object" ? entry : {}) as Partial<SlashCommandOption>;
        if (typeof option.id !== "string" || !option.id) throw new Error(`option ${index + 1} has no id`);
        if (!isCommandOptionType(option.type)) throw new Error(`option ${index + 1} has the unknown type "${String(option.type)}"`);
        return {
            id: option.id,
            name: normalizeCommandName(typeof option.name === "string" ? option.name : ""),
            description: typeof option.description === "string" ? option.description.trim() : "",
            type: option.type,
            required: Boolean(option.required),
        };
    });
    candidates.forEach((candidate, index) => {
        const problem = describeCommandOptionProblem(candidate, candidates, index);
        if (problem) throw new Error(`option ${index + 1} (${candidate.name || "unnamed"}): ${problem}`);
    });
    return candidates;
}

/**
 * Reads a bot's saved commands, the same rules the editor and the service
 * hold every new one to. A damaged command refuses the whole list, saying
 * which and why: dropping it would lose it for good at the next save.
 */
export function readStoredCommands(raw: unknown, platform: Platform): SlashCommandDefinition[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new Error("its commands are not a list");
    const seen = new Set<string>();
    const perScope = new Map<string, number>();
    return raw.map((entry: unknown, index) => {
        const def = (entry && typeof entry === "object" ? entry : {}) as Partial<SlashCommandDefinition>;
        const label = `saved command ${index + 1}${typeof def.name === "string" && def.name ? ` (/${def.name})` : ""}`;
        const damaged = (why: string) => new Error(`${label} is damaged: ${why}`);
        if (typeof def.id !== "string" || !def.id) throw damaged("it has no id");
        if (typeof def.name !== "string" || typeof def.description !== "string") throw damaged("it has no name or description");
        const scope = def.scope || GLOBAL_SCOPE;
        if (scope !== GLOBAL_SCOPE && !SNOWFLAKE_PATTERN.test(scope)) throw damaged(`"${scope}" is not a server`);
        const problem = describeCommandProblem({ name: def.name, description: def.description }, platform);
        if (problem) throw damaged(problem);
        // servers, parameters and user installs are Discord's
        if (platform !== "discord" && (scope !== GLOBAL_SCOPE || def.userInstall || (Array.isArray(def.options) && def.options.length > 0))) {
            throw damaged(`${platform === "telegram" ? "Telegram" : "Slack"} commands have no server, parameters or user install`);
        }
        const name = normalizeCommandName(def.name);
        if (seen.has(`${scope}:${name}`)) throw damaged(`/${name} is saved twice for the same ${scope === GLOBAL_SCOPE ? "scope" : "server"}`);
        seen.add(`${scope}:${name}`);
        const count = (perScope.get(scope) ?? 0) + 1;
        if (count > MAX_COMMANDS_PER_SCOPE) throw damaged(`it is past Discord's ${MAX_COMMANDS_PER_SCOPE}-command limit`);
        perScope.set(scope, count);
        // Discord honors installation contexts only on global commands
        if (def.userInstall && scope !== GLOBAL_SCOPE) throw damaged("only global commands can be installed by users");
        let options: SlashCommandOption[];
        try {
            options = readStoredOptions(def.options);
        } catch (err) {
            throw damaged(errorMessage(err));
        }
        return { ...def, id: def.id, name, description: def.description, scope, options, userInstall: Boolean(def.userInstall) };
    });
}

// ---------------------------------------------------------------------------
// server explorer
// ---------------------------------------------------------------------------

export const CHANNEL_KIND_LABELS: Record<DiscordChannelKind, string> = {
    text: "Text",
    voice: "Voice",
    category: "Category",
    announcement: "Announcement",
    stage: "Stage",
    forum: "Forum",
    media: "Media",
    other: "Other",
};

/** a round trip to the platform, for a health tile; a dash before one is measured (-1) */
export function latency(ms: number): string {
    return ms < 0 ? "—" : `${Math.round(ms)} ms`;
}

/** A count only a connected bot knows (the servers it is in, who it has seen): unknown ("—") while it is offline. */
export function liveCount(connected: boolean, count: number): string {
    return connected ? String(count) : "—";
}

// compact, honest durations: "4d 3h", "12m 30s", "0s"
export function formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return "0s";
    const seconds = Math.floor(ms / 1000);
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m ${secs}s`;
    return `${secs}s`;
}

