// The blocks that run Bot Creator itself: adding bots, turning them on and
// off, replacing their tokens, deleting them, and their slash commands, and
// the panel-wide set that holds them with the types and the builders. A
// token comes as a secret, so a flow names it without holding it, and goes
// to the vault the way Bot Creator's own dialogs put it there.
import { t } from "../lang";
import { readBlockSecret, type BlockCommandDefinition, type BlockEventDefinition, type BlockSet, type BlockTypeDefinition, type BlockValueDefinition } from "@mileniumhq/paperapi";
import type { BotSummary } from "../bots";
import { COMMAND_OPTION_TYPES, commandOptionTypeLabel, GLOBAL_SCOPE, type CommandMutationResult, type SlashCommandDefinition } from "../types";
import type { Inputs } from "./bot";
import { choice } from "./builders";
import { PLATFORMS, PLATFORM_INFO, type Platform } from "../platforms";
import { blockTypes, optionalId, type ConnectedClients } from "./blockTypes";

// ─── the bots themselves: everything the home screen does ──────────────────

/** One bot as the panel's own blocks read it. */
export interface BotView {
    summary: BotSummary;
    /** the servers it is in now; none while it's offline */
    servers: string[];
    commands: SlashCommandDefinition[];
    /** how long it has been online; 0 while it isn't */
    uptime: number;
}

/** What the panel's bot blocks run against: the service's own bot list and the code its home screen uses. */
export interface BotsBlocksHost {
    /** every bot's id, oldest first */
    ids(): string[];
    /** adds a bot once it logs in with its token (and, for Slack, its app-level token); its id */
    add(platform: Platform, tokens: BotTokens): Promise<string>;
    /** gives a bot a new token, kept once its platform takes it */
    replaceToken(id: string, tokens: BotTokens): Promise<void>;
    /** the bot, or why there is none */
    bot(id: unknown): BotView;
    remove(id: string): Promise<void>;
    setOn(id: string, on: boolean): Promise<void>;
    restart(id: string): Promise<void>;
    createCommand(id: string, input: Record<string, unknown>): Promise<CommandMutationResult>;
    deleteCommand(id: string, commandId: string): Promise<CommandMutationResult>;
    inviteLink(id: string, permissions: string[] | undefined): Promise<string>;
    userInstallLink(id: string): string;
}

/** A bot's token as a block gives it, and a Slack bot's app-level token beside it. */
export interface BotTokens {
    token: string;
    app: string | null;
}

/** The tokens an Add Bot or a Replace Token block was given, as text. */
async function tokensOf(i: Inputs): Promise<BotTokens> {
    return { token: await readBlockSecret(i.token), app: i["app-token"] === undefined || i["app-token"] === null ? null : await readBlockSecret(i["app-token"]) };
}

const tokenInputs = () => ({
    token: { type: "secret", name: t("bots.shared.tokenInputs.token.name") },
    "app-token": { type: "secret", name: t("bots.shared.tokenInputs.appToken.name"), optional: true, description: t("bots.shared.tokenInputs.appToken.description") },
} as const);

/** A slash command, as a value carrying the bot it belongs to, so it can be deleted by itself. */
interface SlashCommandValue {
    id: string;
    bot: string;
    name: string;
    description: string;
    server: string | null;
    "usable-in-dms": boolean;
}

function slashCommandValue(bot: string, command: SlashCommandDefinition): SlashCommandValue {
    return {
        id: command.id,
        bot,
        name: command.name,
        description: command.description,
        server: command.scope === GLOBAL_SCOPE ? null : command.scope,
        "usable-in-dms": command.userInstall,
    };
}

export type BotStatus = "online" | "connecting" | "offline" | "turned off";

/** What the Status of a Bot says. */
export function botStatus(summary: BotSummary): BotStatus {
    if (summary.connected) return "online";
    if (summary.connecting) return "connecting";
    return summary.enabled ? "offline" : "turned off";
}

/** The bot types: a Bot, its slash commands, and an option for one. */
function botTypes(host: BotsBlocksHost): BlockTypeDefinition[] {
    const of = (id: string) => host.bot(id);
    return [
        {
            id: "bot",
            name: t("bots.types.bot.name"),
            icon: "smart_toy",
            description: t("bots.types.bot.description"),
            base: "text",
            choices: () => host.ids().map((id) => choice(host.bot(id).summary.name, id)),
            fields: {
                name: { type: "text", name: t("names.name"), description: t("bots.types.bot.fields.name.description"), resolve: (v: string) => of(v).summary.name },
                platform: {
                    type: "text",
                    name: t("names.platform"),
                    description: PLATFORMS.map((p) => PLATFORM_INFO[p].name).join(", "),
                    resolve: (v: string) => PLATFORM_INFO[of(v).summary.platform].name,
                },
                online: { type: "boolean", name: t("bots.types.bot.fields.online.name"), description: t("bots.types.bot.fields.online.description"), resolve: (v: string) => of(v).summary.connected },
                "turned-on": {
                    type: "boolean",
                    name: t("bots.types.bot.fields.turnedOn.name"),
                    description: t("bots.types.bot.fields.turnedOn.description"),
                    resolve: (v: string) => of(v).summary.enabled,
                },
                status: { type: "text", name: t("names.status"), description: t("descriptions.onlineConnectingOfflineOrTurned"), resolve: (v: string) => botStatus(of(v).summary) },
                error: {
                    type: "text",
                    name: t("bots.types.bot.fields.error.name"),
                    description: t("bots.types.bot.fields.error.description"),
                    optional: true,
                    resolve: (v: string) => of(v).summary.lastError,
                },
                user: {
                    type: "user",
                    name: t("bots.types.bot.fields.user.name"),
                    description: t("bots.types.bot.fields.user.description"),
                    optional: true,
                    resolve: (v: string) => (of(v).summary.platform === "discord" && of(v).summary.applicationId) || null,
                },
                avatar: { type: "url", name: t("names.avatar"), description: t("bots.types.bot.fields.avatar.description"), optional: true, resolve: (v: string) => of(v).summary.avatar || null },
                servers: { type: "list<server>", name: t("names.servers"), description: t("bots.types.bot.fields.servers.description"), resolve: (v: string) => of(v).servers },
                "server-count": { type: "number", name: t("names.serverCount"), resolve: (v: string) => of(v).servers.length },
                "slash-commands": {
                    type: "list<slash-command>",
                    name: t("bots.types.bot.fields.slashCommands.name"),
                    resolve: (v: string) => of(v).commands.map((command) => slashCommandValue(v, command)),
                },
                uptime: { type: "duration", name: t("names.uptime"), description: t("bots.types.bot.fields.uptime.description"), resolve: (v: string) => of(v).uptime },
                added: { type: "timestamp", name: t("bots.types.bot.fields.added.name"), description: t("bots.types.bot.fields.added.description"), resolve: (v: string) => of(v).summary.createdAt },
                "user-install-link": {
                    type: "url",
                    name: t("bots.types.bot.fields.userInstallLink.name"),
                    description: t("bots.types.bot.fields.userInstallLink.description"),
                    optional: true,
                    resolve: (v: string) => (of(v).summary.platform === "discord" ? host.userInstallLink(of(v).summary.id) : null),
                },
            },
        },
        {
            id: "slash-command",
            name: t("bots.types.slashCommand.name"),
            icon: "terminal",
            description: t("bots.types.slashCommand.description"),
            base: "object",
            fields: {
                name: { type: "text", name: t("names.name") },
                description: { type: "text", name: t("names.description") },
                bot: { type: "bot", name: t("names.bot") },
                server: { type: "server", name: t("names.server"), description: t("bots.types.slashCommand.fields.server.description"), optional: true },
                "usable-in-dms": { type: "boolean", name: t("names.usableInDMs") },
            },
        },
        {
            id: "command-option",
            name: t("bots.types.commandOption.name"),
            icon: "tune",
            description: t("bots.types.commandOption.description"),
            base: "object",
            fields: {
                name: { type: "text", name: t("names.name") },
                description: { type: "text", name: t("names.description") },
                type: { type: "text", name: t("names.type") },
                required: { type: "boolean", name: t("names.required") },
            },
        },
    ];
}

const botInput = () => ({ type: "bot", name: t("names.bot") } as const);

/** Every command a block made, or why its platform or Blocks didn't take it. */
function committed(result: CommandMutationResult, what: string): CommandMutationResult {
    if (result.syncError) throw new Error(t("bots.errors.isSavedButItsPlatform", { what, syncError: result.syncError }));
    if (result.triggerError) throw new Error(t("bots.errors.isSavedButItsEvent", { what, triggerError: result.triggerError }));
    return result;
}

/** The blocks that run Bot Creator itself: its bots and their slash commands. */
export function botsBlocks(host: BotsBlocksHost): BlockSet {
    const idOfBot = (value: unknown) => host.bot(value).summary.id;
    const commands: BlockCommandDefinition<Inputs>[] = [
        {
            id: "add-bot",
            name: t("bots.bots.addBot.name"),
            category: t("categories.bots"),
            icon: "add",
            description: t("bots.bots.addBot.description"),
            text: t("bots.bots.addBot.text"),
            inputs: {
                platform: { type: "text", name: t("names.platform"), choices: PLATFORMS.map((p) => choice(PLATFORM_INFO[p].name, p)) },
                ...tokenInputs(),
            },
            output: "bot",
            outputName: t("bots.bots.addBot.output"),
            run: async (i) => host.add(i.platform, await tokensOf(i)),
        },
        {
            id: "replace-bot-token",
            name: t("bots.bots.replaceBotToken.name"),
            category: t("categories.bots"),
            icon: "key",
            description: t("bots.bots.replaceBotToken.description"),
            text: t("bots.bots.replaceBotToken.text"),
            inputs: { bot: botInput(), ...tokenInputs() },
            run: async (i) => host.replaceToken(idOfBot(i.bot), await tokensOf(i)),
        },
        {
            id: "turn-on-bot",
            name: t("bots.bots.turnOnBot.name"),
            category: t("categories.bots"),
            icon: "power",
            description: t("bots.bots.turnOnBot.description"),
            text: t("bots.bots.turnOnBot.text"),
            inputs: { bot: botInput() },
            run: (i) => host.setOn(idOfBot(i.bot), true),
        },
        {
            id: "turn-off-bot",
            name: t("bots.bots.turnOffBot.name"),
            category: t("categories.bots"),
            icon: "power_settings_new",
            description: t("bots.bots.turnOffBot.description"),
            text: t("bots.bots.turnOffBot.text"),
            inputs: { bot: botInput() },
            run: (i) => host.setOn(idOfBot(i.bot), false),
        },
        {
            id: "restart-bot",
            name: t("bots.bots.restartBot.name"),
            category: t("categories.bots"),
            icon: "restart_alt",
            description: t("bots.bots.restartBot.description"),
            text: t("bots.bots.restartBot.text"),
            inputs: { bot: botInput() },
            run: (i) => host.restart(idOfBot(i.bot)),
        },
        {
            id: "delete-bot",
            name: t("bots.bots.deleteBot.name"),
            category: t("categories.bots"),
            icon: "delete",
            description: t("bots.bots.deleteBot.description"),
            text: t("bots.bots.deleteBot.text"),
            dangerous: true,
            inputs: { bot: botInput() },
            run: (i) => host.remove(idOfBot(i.bot)),
        },
        {
            id: "create-slash-command",
            name: t("bots.slashCommands.createSlashCommand.name"),
            category: t("categories.slashCommands"),
            icon: "terminal",
            description: t("bots.slashCommands.createSlashCommand.description"),
            text: t("bots.slashCommands.createSlashCommand.text"),
            inputs: {
                name: { type: "text", name: t("names.name"), maxLength: 32 },
                bot: botInput(),
                description: { type: "text", name: t("names.description"), maxLength: 100 },
                server: { type: "server", name: t("names.server"), optional: true, description: t("bots.slashCommands.createSlashCommand.inputs.server.description") },
                options: { type: "list<command-option>", name: t("names.options"), optional: true },
                dms: {
                    type: "boolean",
                    name: t("names.usableInDMs"),
                    description: t("bots.slashCommands.createSlashCommand.inputs.dms.description"),
                    choices: [choice(t("bots.slashCommands.createSlashCommand.inputs.dms.choices.inServersOnly"), false), choice(t("bots.slashCommands.createSlashCommand.inputs.dms.choices.inDMsToo"), true)],
                },
            },
            output: "slash-command",
            run: async (i) => {
                const bot = idOfBot(i.bot);
                const result = committed(
                    await host.createCommand(bot, {
                        name: i.name,
                        description: i.description,
                        scope: optionalId(i.server, t("discord.shared.idKinds.server")) ?? GLOBAL_SCOPE,
                        options: i.options ?? [],
                        userInstall: i.dms,
                    }),
                    `/${i.name}`,
                );
                return slashCommandValue(bot, result.command);
            },
        },
        {
            id: "delete-slash-command",
            name: t("bots.slashCommands.deleteSlashCommand.name"),
            category: t("categories.slashCommands"),
            icon: "delete",
            description: t("bots.slashCommands.deleteSlashCommand.description"),
            text: t("bots.slashCommands.deleteSlashCommand.text"),
            dangerous: true,
            inputs: { command: { type: "slash-command", name: t("names.slashCommand") } },
            run: async (i) => {
                const command = i.command as SlashCommandValue;
                committed(await host.deleteCommand(idOfBot(command.bot), command.id), `/${command.name}`);
            },
        },
    ];
    const values: BlockValueDefinition<Inputs>[] = [
        {
            id: "create-command-option",
            name: t("bots.slashCommands.createCommandOption.name"),
            category: t("categories.slashCommands"),
            icon: "tune",
            description: t("bots.slashCommands.createCommandOption.description"),
            text: t("bots.slashCommands.createCommandOption.text"),
            inputs: {
                type: { type: "text", name: t("names.type"), choices: COMMAND_OPTION_TYPES.map((type) => choice(commandOptionTypeLabel(type), type)) },
                name: { type: "text", name: t("names.name"), maxLength: 32 },
                description: { type: "text", name: t("names.description"), maxLength: 100 },
                required: { type: "boolean", name: t("names.required"), choices: [choice(t("choices.required"), true), choice(t("choices.optional"), false)] },
            },
            type: "command-option",
            read: (i) => ({ name: i.name, description: i.description, type: i.type, required: i.required }),
        },
        {
            id: "bots",
            name: t("bots.bots.bots.name"),
            category: t("categories.bots"),
            icon: "smart_toy",
            description: t("bots.bots.bots.description"),
            type: "list<bot>",
            changes: true,
            read: () => host.ids(),
        },
        {
            id: "bot",
            name: t("names.bot"),
            category: t("categories.bots"),
            icon: "smart_toy",
            text: t("bots.bots.bot.text"),
            inputs: { bot: { type: "bot", name: t("names.bot") } },
            type: "bot",
            read: (i) => idOfBot(i.bot),
        },
        {
            id: "invite-link",
            name: t("bots.bots.inviteLink.name"),
            category: t("categories.bots"),
            icon: "link",
            description: t("bots.bots.inviteLink.description"),
            text: t("bots.bots.inviteLink.text"),
            inputs: { bot: botInput(), permissions: { type: "list<text>", name: t("bots.bots.inviteLink.inputs.permissions.name"), optional: true } },
            type: "url",
            read: (i) => host.inviteLink(idOfBot(i.bot), i.permissions),
        },
    ];
    const bot = { type: "bot", name: t("names.bot") } as const;
    const events: BlockEventDefinition[] = [
        { id: "bot-added", name: t("bots.bots.botAdded.name"), category: t("categories.bots"), icon: "add", values: { bot } },
        { id: "bot-online", name: t("bots.bots.botOnline.name"), category: t("categories.bots"), icon: "wifi", values: { bot } },
        {
            id: "bot-offline",
            name: t("bots.bots.botOffline.name"),
            category: t("categories.bots"),
            icon: "wifi_off",
            values: { bot, error: { type: "text", name: t("bots.bots.botOffline.values.error.name"), description: t("bots.bots.botOffline.values.error.description"), optional: true } },
        },
        {
            id: "bot-connection-failed",
            name: t("bots.bots.botConnectionFailed.name"),
            category: t("categories.bots"),
            icon: "error",
            values: { bot, error: { type: "text", name: t("names.connectionError") } },
        },
        {
            id: "bot-deleted",
            name: t("bots.bots.botDeleted.name"),
            category: t("categories.bots"),
            icon: "delete",
            values: { name: { type: "text", name: t("bots.bots.botDeleted.values.name.name"), description: t("bots.bots.botDeleted.values.name.description") } },
        },
    ];
    return { commands, values, events };
}

/** The sections the panel's and its bots' blocks sit in; registered with the types, before any bot's blocks. */
const BLOCK_CATEGORIES = () => ([
    { name: t("categories.bots"), icon: "smart_toy" },
    { name: t("categories.bot"), icon: "settings" },
    { name: t("categories.server"), icon: "dns" },
    { name: t("categories.channels"), icon: "tag" },
    { name: t("categories.threads"), icon: "forum" },
    { name: t("categories.chats"), icon: "chat_bubble" },
    { name: t("categories.messages"), icon: "chat" },
    { name: t("categories.reactions"), icon: "add_reaction" },
    { name: t("categories.embeds"), icon: "featured_play_list" },
    { name: t("categories.members"), icon: "group" },
    { name: t("categories.roles"), icon: "shield_person" },
    { name: t("categories.slashCommands"), icon: "terminal" },
    { name: t("categories.responses"), icon: "reply" },
    { name: t("categories.buttonsMenus"), icon: "smart_button" },
    { name: t("categories.modals"), icon: "dialogs" },
]);

/** Bot Creator's panel-wide blocks: every platform's types, and the bots themselves. */
export function panelBlocks(clients: ConnectedClients, bots: BotsBlocksHost, platformTypes: BlockTypeDefinition[]): BlockSet {
    const own = botsBlocks(bots);
    return { categories: BLOCK_CATEGORIES(), types: [...blockTypes(clients), ...platformTypes, ...botTypes(bots)], commands: own.commands, values: own.values, events: own.events };
}
