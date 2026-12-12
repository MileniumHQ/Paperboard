// How the service is reached: the calls the panel's own page and widgets
// make, and what the panel's bot blocks in Blocks run. Both name the bot and
// run the same code as Bot Creator's home screen.
import { t } from "./lang";
import { loadDiscord } from "./discord";
import { permissionNames, searchMembers } from "./discordOps";
import { DiscordSession } from "./discordSession";
import { PLATFORM_INFO, isPlatform, isSlackBotToken, slackAppId, slackCredential, type Platform } from "./platforms";
import type { BotTokens, BotsBlocksHost } from "./blocks/bots";
import { MEMBER_SEARCH_LIMIT } from "./types";
import { DEFAULT_SELECTED_PERMISSIONS } from "./permissions";
import { PANEL_ID, byCreation, createBotId, newTokenName, tokenName, type BotSummary } from "./bots";
import { buildGuildDetail, buildMemberSummaries } from "./explorer";
import { botPicture } from "./pictures";
import { appIdOf, bots, requireBot, requireReadable, summary, type BotEntry } from "./registry";
import { createCommand, deleteCommand } from "./commands";
import { addBot, deleteBot, replaceToken, restart, setEnabled } from "./lifecycle";
import { secretsApi, type CallHandlers } from "@mileniumhq/paperapi";
import type { botCreatorContract } from "./contract";

async function buildInviteUrl(appId: string, permissions: string[]): Promise<string> {
    if (!appId) {
        throw new Error(t("calls.noAppIdInvite"));
    }
    // typo'd permission names must fail loud, never silently vanish
    const names = await permissionNames(permissions);
    const { PermissionsBitField } = await loadDiscord();
    const bitfield = new PermissionsBitField(names);
    // applications.commands is requested because the panel registers slash
    // commands (see syncSlashCommands); an invite without it produces a bot
    // that registers commands it can never receive interactions for
    return `https://discord.com/api/oauth2/authorize?client_id=${appId}&scope=bot%20applications.commands&permissions=${bitfield.bitfield.toString()}`;
}

// User installs carry no bot permissions: the link authorizes
// applications.commands for the user's own account. It only works once
// User Install is enabled for the app in the Discord developer portal.
function buildUserInstallUrl(appId: string): string {
    if (!appId) {
        throw new Error(t("calls.noAppIdInstall"));
    }
    return `https://discord.com/api/oauth2/authorize?client_id=${appId}&integration_type=1&scope=applications.commands`;
}

// a widget with no bot chosen can't say which one to show
function widgetBot(id: unknown): BotEntry {
    if (id === undefined || id === "") throw new Error(t("calls.noBotForWidget"));
    return requireBot(id);
}

/** A Discord bot's session, or why the bot has none: servers, invites and user installs are Discord's. */
function discordSession(entry: BotEntry): DiscordSession {
    if (entry.session instanceof DiscordSession) return entry.session;
    throw new Error(t("calls.discordOnly", { name: entry.stored.name, platform: PLATFORM_INFO[entry.stored.platform].name }));
}

/** The application id a Discord bot's links are made for. */
function discordAppId(entry: BotEntry): string {
    discordSession(entry);
    return appIdOf(entry);
}

function requireGuild(entry: BotEntry, guildId: string) {
    const id = guildId.trim();
    if (!id) throw new Error(t("calls.guildIdRequired"));
    const guild = discordSession(entry).requireClient().guilds.cache.get(id);
    if (!guild) throw new Error(t("calls.guildUnavailable", { id }));
    return guild;
}

/**
 * What the panel's own page and widgets ask the service (its contract). Each takes the bot's id in its input, and
 * none of them is a block: what a person automates is in blocks/.
 */
// reading the saved bots again is the service's own, since it starts the bots (service.ts)
export const serviceCalls: Omit<CallHandlers<typeof botCreatorContract>, "readBotsAgain"> = {
    getBotInfo: ({ bot }) => requireBot(bot).session.info(),
    getWidgetStatus: ({ bot }) => {
        const entry = widgetBot(bot);
        return { ...entry.session.widgetStatus(entry.hasToken, entry.stored), platform: entry.stored.platform };
    },
    getCommandActivity: ({ bot }) => widgetBot(bot).session.activity.snapshot(),
    getInviteUrl: ({ bot, permissions }) => buildInviteUrl(discordAppId(requireBot(bot)), permissions),
    getUserInstallUrl: ({ bot }) => buildUserInstallUrl(discordAppId(requireBot(bot))),
    addBot: ({ bot, platform }) => addBot(bot, platform),
    connectBot: async ({ bot }) => {
        requireReadable();
        await setEnabled(widgetBot(bot), true);
    },
    disconnectBot: async ({ bot }) => {
        requireReadable();
        await setEnabled(requireBot(bot), false);
    },
    replaceToken: ({ bot }) => replaceToken(requireBot(bot)),
    deleteBot: ({ bot, anyway }) => deleteBot(requireBot(bot), anyway === true),
    getHealth: ({ bot }) => requireBot(bot).session.health(),
    getGuildDetail: ({ bot, guildId }) => buildGuildDetail(requireGuild(requireBot(bot), guildId)),
    searchGuildMembers: async ({ bot, guildId, query }) => {
        const guild = requireGuild(requireBot(bot), guildId);
        const members = await searchMembers(guild, query.trim(), MEMBER_SEARCH_LIMIT);
        return buildMemberSummaries(members.values());
    },
    createCommand: (input) => createCommand(requireBot(input.bot), input),
    deleteCommand: ({ bot, id }) => deleteCommand(requireBot(bot), id),
    getPicture: ({ url }) => botPicture(url),
    sendMessage: ({ bot, channel, content }) => requireBot(bot).session.send(channel, content),
};

// what a widget's "Bot" dropdown offers in Home's gallery
export const botChoices = () => byCreation([...bots.values()].map(summary)).map((bot) => ({ value: bot.id, label: bot.name }));

/** A bot a Blocks block names, or why it can't be found. */
function blocksBot(id: unknown): BotEntry {
    const entry = typeof id === "string" ? bots.get(id) : undefined;
    if (entry) return entry;
    if (typeof id !== "string" || !id.trim()) throw new Error(t("calls.pickBot"));
    throw new Error(t("calls.noSuchBot", { id }));
}

/** The credential the vault keeps for a bot of `platform`, as Bot Creator's token dialogs make it. */
function credentialOf(platform: Platform, tokens: BotTokens): string {
    if (platform !== "slack") {
        if (tokens.app !== null) throw new Error(t("calls.noAppToken", { platform: PLATFORM_INFO[platform].name }));
        return tokens.token.trim();
    }
    if (tokens.app === null || !slackAppId(tokens.app)) throw new Error(t("calls.needsAppToken"));
    if (!isSlackBotToken(tokens.token)) throw new Error(t("platforms.slackCredential.notBotToken"));
    return slackCredential({ app: tokens.app, bot: tokens.token });
}

/** What the panel's own bot blocks run: the same code as Bot Creator's home screen. */
export const blocksBots: BotsBlocksHost = {
    ids: () => byCreation([...bots.values()].map(summary)).map((bot) => bot.id),
    // as Bot Creator's Add Bot dialog: the token to the vault under the new bot's id, then the bot
    add: async (platform, tokens) => {
        if (!isPlatform(platform)) throw new Error(t("calls.notPlatform", { platform: String(platform) }));
        const id = createBotId();
        await secretsApi.set(tokenName(id), credentialOf(platform, tokens), PANEL_ID);
        return (await addBot(id, platform)).id;
    },
    // as its Replace Token dialog: the new token beside the saved one, which goes only once the platform takes it
    replaceToken: async (id, tokens) => {
        const entry = blocksBot(id);
        await secretsApi.set(newTokenName(entry.stored.id), credentialOf(entry.stored.platform, tokens), PANEL_ID);
        await replaceToken(entry);
    },
    bot: (id) => {
        const entry = blocksBot(id);
        return {
            summary: summary(entry),
            servers: entry.stored.platform === "discord" && entry.session.connected() ? entry.session.places().map((place) => place.id) : [],
            commands: entry.stored.commands,
            uptime: entry.session.health().uptimeMs,
        };
    },
    remove: async (id) => {
        const result = await deleteBot(blocksBot(id));
        if ("refused" in result) throw new Error(t("calls.keptBecauseRefused", { refused: result.refused }));
    },
    setOn: async (id, on) => {
        requireReadable();
        await setEnabled(blocksBot(id), on);
    },
    restart: async (id) => {
        requireReadable();
        await restart(blocksBot(id));
    },
    createCommand: (id, input) => createCommand(blocksBot(id), input),
    deleteCommand: (id, commandId) => deleteCommand(blocksBot(id), commandId),
    inviteLink: (id, permissions) => buildInviteUrl(discordAppId(blocksBot(id)), permissions ?? DEFAULT_SELECTED_PERMISSIONS),
    userInstallLink: (id) => buildUserInstallUrl(discordAppId(blocksBot(id))),
};
