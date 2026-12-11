// The types every Discord bot's blocks share (a Channel, a User, a
// Message...), with the fields Blocks reads off them, and the ids they are
// typed as. Telegram's and Slack's are in their own folders.
import { t } from "../lang";
import type { Client } from "discord.js";
import type { BlockTypeDefinition } from "@mileniumhq/paperapi";
import { memberRoles, messageReactions, pinnedMessages, pollResults, roleMembers } from "../botOps";
import { MessageOps } from "../discordOps";
import { describeChannelKind } from "../explorer";
import { SNOWFLAKE_PATTERN } from "../types";
import { errorMessage } from "@mileniumhq/paperapi";

/** A message, by its id and the channel it is in: a message can't be found without both. */
export interface MessageRef {
    id: string;
    channel: string;
}

/** A person as a member of one server. */
interface MemberRef {
    user: string;
    server: string;
}

// ─── ids ────────────────────────────────────────────────────────────────────

const MENTION = /^<(?:#|@!?|@&)(\d+)>$/;

/** A Discord id from text: the id itself, or a mention of it (<#id>, <@id>, <@&id>). */
export function idOf(value: unknown, what: string): string {
    const text = typeof value === "string" ? value.trim() : "";
    const id = MENTION.exec(text)?.[1] ?? text;
    if (!SNOWFLAKE_PATTERN.test(id)) throw new Error(t("discord.errors.isntAId", { text, what }));
    return id;
}

export function optionalId(value: unknown, what: string): string | undefined {
    return value === undefined || value === "" ? undefined : idOf(value, what);
}

export function messageRef(value: MessageRef): MessageRef {
    return { id: idOf(value.id, t("discord.shared.idKinds.message")), channel: idOf(value.channel, t("discord.shared.idKinds.channel")) };
}

export const ref = (message: { id: string; channelId: string }): MessageRef => ({ id: message.id, channel: message.channelId });

// ─── finding things for a type's fields ─────────────────────────────────────

/** The connected bots' clients: every bot's, or one bot's (none while it's offline). A type's fields are the panel's, so they ask whichever bot can see the value. */
export type ConnectedClients = (bot?: string) => Client[];

/** The servers the clients are in, once each, and whether there's more than one (so a choice names its server). */
function guildsOf(clients: Client[]) {
    const guilds = [...new Map(clients.flatMap((c) => [...c.guilds.cache.values()].map((g) => [g.id, g] as const))).values()];
    return { guilds, named: (label: string, guild: { name: string }) => (guilds.length > 1 ? t("discord.shared.labelInServer", { label, server: guild.name }) : label) };
}

/** A Discord channel category: it holds channels, nothing is sent to it. */
const CATEGORY_CHANNEL = 4;

async function locate<T>(
    clients: ConnectedClients,
    what: string,
    cached: (client: Client) => T | undefined,
    fetch?: (client: Client) => Promise<T | null | undefined>,
): Promise<{ client: Client; found: T }> {
    const live = clients();
    if (!live.length) throw new Error(t("discord.errors.noBotIsConnectedTo", { what }));
    for (const client of live) {
        const found = cached(client);
        if (found) return { client, found };
    }
    if (!fetch) throw new Error(t("discord.errors.noneOfTheConnectedBots", { what }));
    const problems: string[] = [];
    for (const client of live) {
        try {
            const found = await fetch(client);
            if (found) return { client, found };
            problems.push(t("discord.shared.notFound", { what }));
        } catch (err) {
            problems.push(errorMessage(err));
        }
    }
    throw new Error(t("discord.errors.noneOfTheConnectedBots2", { what, problems: [...new Set(problems)].join("; ") }));
}

function finder(clients: ConnectedClients) {
    return {
        server: (value: unknown) => {
            const id = idOf(value, t("discord.shared.idKinds.server"));
            return locate(clients, t("discord.shared.lookups.server", { id }), (c) => c.guilds.cache.get(id));
        },
        channel: (value: unknown) => {
            const id = idOf(value, t("discord.shared.idKinds.channel"));
            return locate(clients, t("discord.shared.lookups.channel", { id }), (c) => c.channels.cache.get(id), (c) => c.channels.fetch(id));
        },
        user: (value: unknown) => {
            const id = idOf(value, t("discord.shared.idKinds.user"));
            return locate(clients, t("discord.shared.lookups.user", { id }), (c) => c.users.cache.get(id), (c) => c.users.fetch(id));
        },
        role: (value: unknown) => {
            const id = idOf(value, t("discord.shared.idKinds.role"));
            return locate(clients, t("discord.shared.lookups.role", { id }), (c) => {
                for (const guild of c.guilds.cache.values()) {
                    const role = guild.roles.cache.get(id);
                    if (role) return role;
                }
                return undefined;
            });
        },
        member: async (value: MemberRef) => {
            const user = idOf(value.user, t("discord.shared.idKinds.user"));
            const { client, found: guild } = await finder(clients).server(value.server);
            return { client, found: await guild.members.fetch(user) };
        },
        message: async (value: MessageRef) => {
            const message = messageRef(value);
            const { client } = await finder(clients).channel(message.channel);
            return { client, found: await new MessageOps(client).fetchMessage(message.channel, message.id), ref: message };
        },
    };
}

// ─── types ──────────────────────────────────────────────────────────────────

/** The panel's types, for blocksApi.panel(): every bot's blocks use them. */
export function blockTypes(clients: ConnectedClients): BlockTypeDefinition[] {
    const find = finder(clients);
    const channelOf = async (value: string) => (await find.channel(value)).found as any;
    return [
        {
            id: "server",
            name: t("discord.types.server.name"),
            icon: "dns",
            description: t("discord.types.server.description"),
            base: "text",
            // the servers the block's bot is in, or any bot's
            choices: ({ project }) => guildsOf(clients(project)).guilds.map((g) => ({ label: g.name, value: g.id })),
            fields: {
                name: { type: "text", name: t("names.name"), resolve: async (v: string) => (await find.server(v)).found.name },
                "member-count": { type: "number", name: t("names.memberCount"), resolve: async (v: string) => (await find.server(v)).found.memberCount },
                owner: { type: "user", name: t("discord.types.server.fields.owner.name"), resolve: async (v: string) => (await find.server(v)).found.ownerId },
                channels: {
                    type: "list<channel>",
                    name: t("discord.types.server.fields.channels.name"),
                    resolve: async (v: string) => [...(await find.server(v)).found.channels.cache.keys()],
                },
                roles: {
                    type: "list<role>",
                    name: t("names.roles"),
                    description: t("descriptions.highestFirstWithoutTheEveryone"),
                    resolve: async (v: string) => {
                        const guild = (await find.server(v)).found;
                        return [...guild.roles.cache.values()].filter((r) => r.id !== guild.id).sort((a, b) => b.position - a.position).map((r) => r.id);
                    },
                },
            },
        },
        {
            id: "channel",
            name: t("discord.types.channel.name"),
            icon: "tag",
            description: t("discord.types.channel.description"),
            base: "text",
            choices: ({ project }) => {
                const { guilds, named } = guildsOf(clients(project));
                return guilds.flatMap((g) =>
                    [...g.channels.cache.values()]
                        .filter((c) => c.type !== CATEGORY_CHANNEL)
                        .sort((a, b) => ("position" in a ? a.position : 0) - ("position" in b ? b.position : 0))
                        .map((c) => ({ label: named(`#${c.name}`, g), value: c.id })),
                );
            },
            fields: {
                name: {
                    type: "text",
                    name: t("names.name"),
                    resolve: async (v: string) => {
                        const channel = await channelOf(v);
                        if (typeof channel.name !== "string") throw new Error(t("discord.errors.channelHasNoNameIts", { id: channel.id }));
                        return channel.name;
                    },
                },
                kind: {
                    type: "text",
                    name: t("names.kind"),
                    description: t("descriptions.textVoiceCategoryAnnouncementStage"),
                    resolve: async (v: string) => describeChannelKind(Number((await channelOf(v)).type)),
                },
                topic: {
                    type: "text",
                    name: t("names.topic"),
                    description: t("descriptions.noneWhenItHasNone"),
                    optional: true,
                    resolve: async (v: string) => {
                        const channel = await channelOf(v);
                        if (!("topic" in channel)) throw new Error(t("discord.errors.channelIsAKindThat", { id: channel.id }));
                        return channel.topic || null;
                    },
                },
                server: {
                    type: "server",
                    name: t("names.server"),
                    resolve: async (v: string) => {
                        const channel = await channelOf(v);
                        if (!channel.guildId) throw new Error(t("discord.errors.channelIsntInAServer", { id: channel.id }));
                        return channel.guildId;
                    },
                },
                mention: { type: "text", name: t("names.mention"), resolve: (v: string) => `<#${idOf(v, t("discord.shared.idKinds.channel"))}>` },
                "pinned-messages": {
                    type: "list<message>",
                    name: t("discord.types.channel.fields.pinnedMessages.name"),
                    description: t("discord.types.channel.fields.pinnedMessages.description"),
                    resolve: async (v: string) => {
                        const { client, found } = await find.channel(v);
                        return (await pinnedMessages(client, found.id)).map((pin) => ref(pin.message));
                    },
                },
            },
        },
        {
            id: "user",
            name: t("discord.types.user.name"),
            icon: "person",
            description: t("discord.types.user.description"),
            base: "text",
            fields: {
                username: { type: "text", name: t("names.username"), resolve: async (v: string) => (await find.user(v)).found.username },
                "display-name": { type: "text", name: t("names.displayName"), resolve: async (v: string) => (await find.user(v)).found.displayName },
                "is-bot": { type: "boolean", name: t("names.isABot"), resolve: async (v: string) => (await find.user(v)).found.bot },
                avatar: { type: "url", name: t("names.avatar"), resolve: async (v: string) => (await find.user(v)).found.displayAvatarURL() },
                mention: { type: "text", name: t("names.mention"), resolve: (v: string) => `<@${idOf(v, t("discord.shared.idKinds.user"))}>` },
            },
        },
        {
            id: "member",
            name: t("discord.types.member.name"),
            icon: "badge",
            description: t("discord.types.member.description"),
            base: "object",
            fields: {
                user: { type: "user", name: t("names.user") },
                server: { type: "server", name: t("names.server") },
                nickname: {
                    type: "text",
                    name: t("names.nickname"),
                    description: t("descriptions.noneWhenTheyHaveNone"),
                    optional: true,
                    resolve: async (v: MemberRef) => (await find.member(v)).found.nickname || null,
                },
                "display-name": { type: "text", name: t("names.displayName"), resolve: async (v: MemberRef) => (await find.member(v)).found.displayName },
                roles: {
                    type: "list<role>",
                    name: t("names.roles"),
                    description: t("descriptions.highestFirstWithoutTheEveryone"),
                    resolve: async (v: MemberRef) => memberRoles((await find.member(v)).found).map((role) => role.id),
                },
                "joined-at": {
                    type: "timestamp",
                    name: t("discord.types.member.fields.joinedAt.name"),
                    resolve: async (v: MemberRef) => {
                        const member = (await find.member(v)).found;
                        if (member.joinedTimestamp === null) throw new Error(t("discord.errors.discordDidntSayWhenJoined", { username: member.user.username }));
                        return member.joinedTimestamp;
                    },
                },
                "timed-out": {
                    type: "boolean",
                    name: t("discord.types.member.fields.timedOut.name"),
                    resolve: async (v: MemberRef) => ((await find.member(v)).found.communicationDisabledUntilTimestamp ?? 0) > Date.now(),
                },
                "in-voice": { type: "boolean", name: t("discord.types.member.fields.inVoice.name"), resolve: async (v: MemberRef) => Boolean((await find.member(v)).found.voice.channelId) },
                "voice-channel": {
                    type: "channel",
                    name: t("names.voiceChannel"),
                    resolve: async (v: MemberRef) => {
                        const member = (await find.member(v)).found;
                        if (!member.voice.channelId) throw new Error(t("discord.errors.isntInAVoiceChannel", { username: member.user.username }));
                        return member.voice.channelId;
                    },
                },
            },
        },
        {
            id: "role",
            name: t("discord.types.role.name"),
            icon: "workspace_premium",
            description: t("discord.types.role.description"),
            base: "text",
            // highest first, without the everyone role, as a server's Roles reads
            choices: ({ project }) => {
                const { guilds, named } = guildsOf(clients(project));
                return guilds.flatMap((g) =>
                    [...g.roles.cache.values()]
                        .filter((r) => r.id !== g.id)
                        .sort((a, b) => b.position - a.position)
                        .map((r) => ({ label: named(`@${r.name}`, g), value: r.id })),
                );
            },
            fields: {
                name: { type: "text", name: t("names.name"), resolve: async (v: string) => (await find.role(v)).found.name },
                color: { type: "color", name: t("names.color"), resolve: async (v: string) => (await find.role(v)).found.hexColor },
                server: { type: "server", name: t("names.server"), resolve: async (v: string) => (await find.role(v)).found.guild.id },
                mention: { type: "text", name: t("names.mention"), resolve: (v: string) => `<@&${idOf(v, t("discord.shared.idKinds.role"))}>` },
                "member-count": {
                    type: "number",
                    name: t("names.memberCount"),
                    resolve: async (v: string) => {
                        const { client, found } = await find.role(v);
                        return (await roleMembers(client, found.id, found.guild.id)).total;
                    },
                },
                members: {
                    type: "list<user>",
                    name: t("discord.types.role.fields.members.name"),
                    description: t("discord.types.role.fields.members.description"),
                    resolve: async (v: string) => {
                        const { client, found } = await find.role(v);
                        return (await roleMembers(client, found.id, found.guild.id)).members.map((m) => m.id);
                    },
                },
            },
        },
        {
            id: "message",
            name: t("discord.types.message.name"),
            icon: "chat",
            description: t("discord.types.message.description"),
            base: "object",
            fields: {
                id: { type: "text", name: t("names.iD") },
                channel: { type: "channel", name: t("names.channel") },
                content: { type: "text", name: t("names.content"), resolve: async (v: MessageRef) => (await find.message(v)).found.content ?? "" },
                author: { type: "user", name: t("names.author"), resolve: async (v: MessageRef) => (await find.message(v)).found.author.id },
                "sent-at": { type: "timestamp", name: t("discord.types.message.fields.sentAt.name"), resolve: async (v: MessageRef) => (await find.message(v)).found.createdTimestamp },
                link: { type: "url", name: t("names.link"), resolve: async (v: MessageRef) => (await find.message(v)).found.url },
                pinned: { type: "boolean", name: t("discord.types.message.fields.pinned.name"), resolve: async (v: MessageRef) => Boolean((await find.message(v)).found.pinned) },
                reactions: {
                    type: "list<reaction>",
                    name: t("discord.types.message.fields.reactions.name"),
                    resolve: async (v: MessageRef) => {
                        const { client, ref: at } = await find.message(v);
                        return (await messageReactions(client, at.channel, at.id)).map((r) => ({ emoji: r.emoji, count: r.count, users: r.users.map((u) => u.userId) }));
                    },
                },
                poll: {
                    type: "poll",
                    name: t("names.poll"),
                    resolve: async (v: MessageRef) => {
                        const { client, ref: at } = await find.message(v);
                        return pollResults(client, at.channel, at.id);
                    },
                },
            },
        },
        {
            id: "reaction",
            name: t("discord.types.reaction.name"),
            icon: "add_reaction",
            description: t("discord.types.reaction.description"),
            base: "object",
            fields: {
                emoji: { type: "text", name: t("names.emoji") },
                count: { type: "number", name: t("names.count") },
                users: { type: "list<user>", name: t("discord.types.reaction.fields.users.name") },
            },
        },
        {
            id: "poll",
            name: t("discord.types.poll.name"),
            icon: "ballot",
            base: "object",
            fields: {
                question: { type: "text", name: t("names.question") },
                closed: { type: "boolean", name: t("discord.types.poll.fields.closed.name") },
                answers: { type: "list<poll-answer>", name: t("names.answers") },
            },
        },
        {
            id: "poll-answer",
            name: t("discord.types.pollAnswer.name"),
            icon: "how_to_vote",
            base: "object",
            fields: {
                text: { type: "text", name: t("names.text") },
                votes: { type: "number", name: t("discord.types.pollAnswer.fields.votes.name") },
            },
        },
        {
            id: "interaction",
            name: t("discord.types.interaction.name"),
            icon: "reply",
            description: t("discord.types.interaction.description"),
            base: "text",
        },
        { id: "embed", name: t("discord.types.embed.name"), icon: "article", description: t("discord.types.embed.description"), base: "object" },
        { id: "component", name: t("discord.types.component.name"), icon: "smart_button", description: t("discord.types.component.description"), base: "object" },
        { id: "text-field", name: t("discord.types.textField.name"), icon: "text_fields", description: t("discord.types.textField.description"), base: "object" },
    ];
}
