// The events a bot's project fires, and what its session heard as each
// one's payload.
import { t } from "../lang";
import { createHash } from "node:crypto";
import type { BlockEventDefinition } from "@mileniumhq/paperapi";
import { MAX_MODAL_FIELDS } from "../payloads";
import { describeChannelKind } from "../explorer";
import { GLOBAL_SCOPE, commandTriggerId, type CommandOptionType, type SlashCommandDefinition } from "../types";
import type { MessageRef } from "./blockTypes";

// ─── events ─────────────────────────────────────────────────────────────────

const inServer = () => ({ type: "server", name: t("names.server"), description: t("discord.shared.inServer.description"), optional: true } as const);
const messageValues = () => ({
    message: { type: "message", name: t("names.message") },
    content: { type: "text", name: t("names.messageText") },
    author: { type: "user", name: t("names.messageAuthor") },
    channel: { type: "channel", name: t("names.channel") },
    server: inServer(),
} as const);
const channelFilter = () => ({ channel: { type: "channel", name: t("names.channel"), optional: true } } as const);
const serverFilter = () => ({ server: { type: "server", name: t("names.server"), optional: true } } as const);
const reactionValues = () => ({
    emoji: { type: "text", name: t("names.reactionEmoji") },
    user: { type: "user", name: t("discord.shared.reactionValues.user.name") },
    message: { type: "message", name: t("discord.shared.reactionValues.message.name") },
    channel: { type: "channel", name: t("names.channel") },
} as const);
const channelValues = () => ({
    channel: { type: "channel", name: t("names.channel") },
    name: { type: "text", name: t("names.channelName") },
    kind: { type: "text", name: t("discord.shared.channelValues.kind.name"), description: t("descriptions.textVoiceCategoryAnnouncementStage") },
    server: { type: "server", name: t("names.server") },
} as const);
const roleValues = () => ({
    member: { type: "member", name: t("names.member") },
    user: { type: "user", name: t("names.user") },
    role: { type: "role", name: t("names.role") },
    server: { type: "server", name: t("names.server") },
} as const);

export const staticEvents = (): BlockEventDefinition[] => ([
    { id: "message-received", name: t("discord.messages.messageReceived.name"), category: t("categories.messages"), icon: "chat", text: t("discord.messages.messageReceived.text"), inputs: channelFilter(), filters: { channel: "channel" }, values: messageValues() },
    { id: "message-edited", name: t("discord.messages.messageEdited.name"), category: t("categories.messages"), icon: "edit_note", text: t("discord.messages.messageEdited.text"), inputs: channelFilter(), filters: { channel: "channel" }, values: messageValues() },
    {
        id: "message-deleted",
        name: t("discord.messages.messageDeleted.name"),
        category: t("categories.messages"),
        icon: "delete",
        text: t("discord.messages.messageDeleted.text"),
        inputs: channelFilter(),
        filters: { channel: "channel" },
        values: { message: { type: "message", name: t("names.message") }, channel: { type: "channel", name: t("names.channel") }, server: inServer() },
    },
    {
        id: "reaction-added",
        name: t("discord.reactions.reactionAdded.name"),
        category: t("categories.reactions"),
        icon: "add_reaction",
        text: t("discord.reactions.reactionAdded.text"),
        inputs: { emoji: { type: "text", name: t("names.emoji"), optional: true } },
        filters: { emoji: "emoji" },
        values: reactionValues(),
    },
    {
        id: "reaction-removed",
        name: t("discord.reactions.reactionRemoved.name"),
        category: t("categories.reactions"),
        icon: "heart_broken",
        text: t("discord.reactions.reactionRemoved.text"),
        inputs: { emoji: { type: "text", name: t("names.emoji"), optional: true } },
        filters: { emoji: "emoji" },
        values: reactionValues(),
    },
    {
        id: "component-used",
        name: t("discord.buttonsMenus.componentUsed.name"),
        category: t("categories.buttonsMenus"),
        icon: "touch_app",
        description: t("discord.buttonsMenus.componentUsed.description"),
        text: t("discord.buttonsMenus.componentUsed.text"),
        inputs: { "component-id": { type: "text", name: t("names.componentID"), optional: true } },
        filters: { "component-id": "component-id" },
        values: {
            "component-id": { type: "text", name: t("names.componentID") },
            interaction: { type: "interaction", name: t("names.interaction") },
            user: { type: "user", name: t("names.user") },
            channel: { type: "channel", name: t("names.channel") },
            server: inServer(),
            message: { type: "message", name: t("names.message") },
            pick: { type: "text", name: t("discord.buttonsMenus.componentUsed.values.pick.name"), description: t("discord.buttonsMenus.componentUsed.values.pick.description"), optional: true },
            picks: { type: "list<text>", name: t("discord.buttonsMenus.componentUsed.values.picks.name"), description: t("discord.buttonsMenus.componentUsed.values.picks.description") },
        },
    },
    {
        id: "modal-submitted",
        name: t("discord.modals.modalSubmitted.name"),
        category: t("categories.modals"),
        icon: "dynamic_form",
        description: t("descriptions.answerToField1Is"),
        text: t("discord.modals.modalSubmitted.text"),
        inputs: { "modal-id": { type: "text", name: t("names.modalID"), optional: true } },
        filters: { "modal-id": "modal-id" },
        values: {
            "modal-id": { type: "text", name: t("names.modalID") },
            interaction: { type: "interaction", name: t("names.interaction") },
            user: { type: "user", name: t("names.user") },
            channel: { type: "channel", name: t("names.channel") },
            server: inServer(),
            ...Object.fromEntries(
                Array.from({ length: MAX_MODAL_FIELDS }, (_, i) => [`field-${i + 1}`, { type: "text", name: t("names.answerToField", { number: i + 1 }), description: t("discord.modals.modalSubmitted.values.description"), optional: true }]),
            ),
        },
    },
    {
        id: "member-joined",
        name: t("discord.members.memberJoined.name"),
        category: t("categories.members"),
        icon: "person_add",
        text: t("discord.members.memberJoined.text"),
        inputs: serverFilter(),
        filters: { server: "server" },
        values: { member: { type: "member", name: t("names.member") }, user: { type: "user", name: t("names.user") }, server: { type: "server", name: t("names.server") } },
    },
    {
        id: "member-left",
        name: t("discord.members.memberLeft.name"),
        category: t("categories.members"),
        icon: "person_remove",
        text: t("discord.members.memberLeft.text"),
        inputs: serverFilter(),
        filters: { server: "server" },
        values: { user: { type: "user", name: t("names.user") }, server: { type: "server", name: t("names.server") } },
    },
    {
        id: "member-banned",
        name: t("discord.members.memberBanned.name"),
        category: t("categories.members"),
        icon: "block",
        text: t("discord.members.memberBanned.text"),
        inputs: serverFilter(),
        filters: { server: "server" },
        values: { user: { type: "user", name: t("names.user") }, server: { type: "server", name: t("names.server") }, reason: { type: "text", name: t("discord.members.memberBanned.values.reason.name"), description: t("discord.members.memberBanned.values.reason.description"), optional: true } },
    },
    {
        id: "voice-changed",
        name: t("discord.members.voiceChanged.name"),
        category: t("categories.members"),
        icon: "spatial_audio",
        values: {
            member: { type: "member", name: t("names.member") },
            user: { type: "user", name: t("names.user") },
            channel: { type: "channel", name: t("names.voiceChannel"), description: t("discord.members.voiceChanged.values.channel.description"), optional: true },
            "previous-channel": { type: "channel", name: t("discord.members.voiceChanged.values.previousChannel.name"), description: t("discord.members.voiceChanged.values.previousChannel.description"), optional: true },
            server: { type: "server", name: t("names.server") },
        },
    },
    {
        id: "member-unbanned",
        name: t("discord.members.memberUnbanned.name"),
        category: t("categories.members"),
        icon: "lock_open",
        text: t("discord.members.memberUnbanned.text"),
        inputs: serverFilter(),
        filters: { server: "server" },
        values: { user: { type: "user", name: t("names.user") }, server: { type: "server", name: t("names.server") } },
    },
    {
        id: "nickname-changed",
        name: t("discord.members.nicknameChanged.name"),
        category: t("categories.members"),
        icon: "badge",
        text: t("discord.members.nicknameChanged.text"),
        inputs: serverFilter(),
        filters: { server: "server" },
        values: {
            member: { type: "member", name: t("names.member") },
            user: { type: "user", name: t("names.user") },
            server: { type: "server", name: t("names.server") },
            nickname: { type: "text", name: t("discord.members.nicknameChanged.values.nickname.name"), description: t("discord.members.nicknameChanged.values.nickname.description"), optional: true },
            "previous-nickname": { type: "text", name: t("discord.members.nicknameChanged.values.previousNickname.name"), description: t("discord.members.nicknameChanged.values.previousNickname.description"), optional: true },
        },
    },
    { id: "role-added", name: t("discord.roles.roleAdded.name"), category: t("categories.roles"), icon: "how_to_reg", text: t("discord.roles.roleAdded.text"), inputs: { role: { type: "role", name: t("names.role"), optional: true } }, filters: { role: "role" }, values: roleValues() },
    { id: "role-removed", name: t("discord.roles.roleRemoved.name"), category: t("categories.roles"), icon: "do_not_disturb_on", text: t("discord.roles.roleRemoved.text"), inputs: { role: { type: "role", name: t("names.role"), optional: true } }, filters: { role: "role" }, values: roleValues() },
    {
        id: "member-roles-changed",
        name: t("discord.roles.memberRolesChanged.name"),
        category: t("categories.roles"),
        icon: "manage_accounts",
        description: t("discord.roles.memberRolesChanged.description"),
        text: t("discord.roles.memberRolesChanged.text"),
        inputs: serverFilter(),
        filters: { server: "server" },
        values: {
            member: { type: "member", name: t("names.member") },
            user: { type: "user", name: t("names.user") },
            server: { type: "server", name: t("names.server") },
            added: { type: "list<role>", name: t("discord.roles.memberRolesChanged.values.added.name") },
            removed: { type: "list<role>", name: t("discord.roles.memberRolesChanged.values.removed.name") },
        },
    },
    {
        id: "role-created",
        name: t("discord.roles.roleCreated.name"),
        category: t("categories.roles"),
        icon: "add_moderator",
        text: t("discord.roles.roleCreated.text"),
        inputs: serverFilter(),
        filters: { server: "server" },
        values: { role: { type: "role", name: t("names.role") }, name: { type: "text", name: t("names.roleName") }, server: { type: "server", name: t("names.server") } },
    },
    {
        id: "role-deleted",
        name: t("discord.roles.roleDeleted.name"),
        category: t("categories.roles"),
        icon: "remove_moderator",
        description: t("discord.roles.roleDeleted.description"),
        text: t("discord.roles.roleDeleted.text"),
        inputs: serverFilter(),
        filters: { server: "server" },
        values: { role: { type: "role", name: t("names.role") }, name: { type: "text", name: t("names.roleName") }, server: { type: "server", name: t("names.server") } },
    },
    {
        id: "channel-created",
        name: t("discord.channels.channelCreated.name"),
        category: t("categories.channels"),
        icon: "add_comment",
        description: t("discord.channels.channelCreated.description"),
        text: t("discord.channels.channelCreated.text"),
        inputs: serverFilter(),
        filters: { server: "server" },
        values: channelValues(),
    },
    {
        id: "channel-deleted",
        name: t("discord.channels.channelDeleted.name"),
        category: t("categories.channels"),
        icon: "delete_forever",
        description: t("discord.channels.channelDeleted.description"),
        text: t("discord.channels.channelDeleted.text"),
        inputs: serverFilter(),
        filters: { server: "server" },
        values: channelValues(),
    },
    {
        id: "thread-created",
        name: t("discord.threads.threadCreated.name"),
        category: t("categories.threads"),
        icon: "forum",
        text: t("discord.threads.threadCreated.text"),
        inputs: channelFilter(),
        filters: { channel: "channel" },
        values: {
            thread: { type: "channel", name: t("names.thread") },
            name: { type: "text", name: t("discord.threads.threadCreated.values.name.name") },
            channel: { type: "channel", name: t("discord.threads.threadCreated.values.channel.name"), description: t("discord.threads.threadCreated.values.channel.description") },
            owner: { type: "user", name: t("discord.threads.threadCreated.values.owner.name") },
            server: { type: "server", name: t("names.server") },
        },
    },
    {
        id: "bot-joined-server",
        name: t("discord.bot.botJoinedServer.name"),
        category: t("categories.bot"),
        icon: "domain_add",
        description: t("discord.bot.botJoinedServer.description"),
        values: { server: { type: "server", name: t("names.server") }, name: { type: "text", name: t("names.serverName"), description: t("discord.bot.botJoinedServer.values.name.description") } },
    },
    {
        id: "bot-left-server",
        name: t("discord.bot.botLeftServer.name"),
        category: t("categories.bot"),
        icon: "domain_disabled",
        description: t("discord.bot.botLeftServer.description"),
        values: { server: { type: "server", name: t("names.server") }, name: { type: "text", name: t("names.serverName"), description: t("discord.bot.botLeftServer.values.name.description"), optional: true } },
    },
    { id: "bot-ready", name: t("discord.bot.botReady.name"), category: t("categories.bot"), icon: "verified", description: t("discord.bot.botReady.description"), values: { bot: { type: "user", name: t("names.botUser") } } },
    { id: "connection-failed", name: t("discord.bot.connectionFailed.name"), category: t("categories.bot"), icon: "error", values: { error: { type: "text", name: t("names.connectionError") } } },
]);

// ─── slash commands ─────────────────────────────────────────────────────────

const OPTION_TYPES: Record<CommandOptionType, string> = {
    string: "text",
    integer: "number",
    number: "number",
    boolean: "boolean",
    user: "user",
    channel: "channel",
    role: "role",
    mentionable: "text",
};

/** The event a slash command starts, by its scope and name, so a recreated command keeps its flows. */
export function commandEventId(command: { scope: string; name: string }): string {
    const hash = createHash("sha256").update(`${command.scope}:${command.name}`).digest("hex").slice(0, 10);
    return `slash-${command.name.replace(/_/g, "-")}-${hash}`;
}

/** Each option's key in the event's values, in the command's order. */
function optionKeys(command: SlashCommandDefinition): string[] {
    const taken = new Set<string>();
    return command.options.map((option) => {
        const base = `option-${option.name.replace(/_/g, "-")}`;
        let key = base;
        for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
        taken.add(key);
        return key;
    });
}

/**
 * The event a slash command starts. Each option is a value of its type; an
 * optional one is none when it wasn't given.
 */
export function commandEvent(command: SlashCommandDefinition): BlockEventDefinition {
    const keys = optionKeys(command);
    const global = command.scope === GLOBAL_SCOPE;
    return {
        id: commandEventId(command),
        name: global ? t("discord.commandEvent.name", { name: command.name }) : t("discord.commandEvent.nameInServer", { name: command.name }),
        category: t("categories.slashCommands"),
        icon: "terminal",
        description: global
            ? command.userInstall
                ? t("discord.commandEvent.descriptionEverywhere", { name: command.name })
                : t("discord.commandEvent.descriptionAnyServer")
            : t("discord.commandEvent.descriptionOneServer"),
        values: {
            interaction: { type: "interaction", name: t("names.interaction") },
            user: { type: "user", name: t("names.user") },
            channel: { type: "channel", name: t("names.channel") },
            server: inServer(),
            ...Object.fromEntries(
                command.options.map((option, index) => {
                    return [
                        keys[index],
                        {
                            type: OPTION_TYPES[option.type],
                            name: option.name,
                            ...(option.required ? {} : { optional: true }),
                            ...(option.description ? { description: option.required ? option.description : t("discord.commandEvent.optionNotGiven", { description: option.description }) } : {}),
                        },
                    ];
                }),
            ),
        },
    };
}

// ─── what a session fires, as Blocks events ─────────────────────────────────

const text = (value: unknown) => (value === undefined || value === null ? "" : String(value));
/** an optional value: none when the session left it out */
const maybe = (value: unknown) => (value === undefined || value === null ? null : String(value));
/** an optional id: none when it's left out or empty, as a direct message's server is */
const maybeId = (value: unknown) => (value === undefined || value === null || value === "" ? null : String(value));
const at = (id: unknown, channelId: unknown): MessageRef => ({ id: text(id), channel: text(channelId) });

/**
 * One of the session's triggers (its name and payload) as the
 * bot's Blocks event. Every trigger a session fires has one.
 */
export function blockEvent(trigger: string, output: any, commands: SlashCommandDefinition[]): { event: string; payload: Record<string, unknown> } {
    const o = output ?? {};
    const message = () => ({ message: at(o.messageId, o.channelId), content: text(o.content), author: text(o.authorId), channel: text(o.channelId), server: maybeId(o.guildId) });
    const reaction = () => ({ emoji: text(o.emoji), user: text(o.userId), message: at(o.messageId, o.channelId), channel: text(o.channelId) });
    const channelChange = () => ({ channel: text(o.channelId), name: text(o.name), kind: describeChannelKind(Number(o.type)), server: text(o.guildId) });
    const roleChange = () => ({ member: { user: text(o.userId), server: text(o.guildId) }, user: text(o.userId), role: text(o.roleId), server: text(o.guildId) });
    switch (trigger) {
        case "on-message":
            return { event: "message-received", payload: message() };
        case "on-message-edited":
            return { event: "message-edited", payload: message() };
        case "on-message-deleted":
            return { event: "message-deleted", payload: { message: at(o.messageId, o.channelId), channel: text(o.channelId), server: maybeId(o.guildId) } };
        case "on-reaction-add":
            return { event: "reaction-added", payload: reaction() };
        case "on-reaction-removed":
            return { event: "reaction-removed", payload: reaction() };
        case "interaction-triggered":
            return {
                event: "component-used",
                payload: {
                    "component-id": text(o.customId),
                    interaction: text(o.interactionId),
                    user: text(o.userId),
                    channel: text(o.channelId),
                    server: maybeId(o.guildId),
                    message: at(o.messageId, o.channelId),
                    pick: maybe(o.value),
                    picks: Array.isArray(o.values) ? o.values.map(text) : [],
                },
            };
        case "modal-submitted":
            return {
                event: "modal-submitted",
                payload: {
                    "modal-id": text(o.modalId),
                    interaction: text(o.interactionId),
                    user: text(o.userId),
                    channel: text(o.channelId),
                    server: maybeId(o.guildId),
                    ...Object.fromEntries(Array.from({ length: MAX_MODAL_FIELDS }, (_, i) => [`field-${i + 1}`, maybe(o[`field${i + 1}`])])),
                },
            };
        case "on-member-join":
            return { event: "member-joined", payload: { member: { user: text(o.userId), server: text(o.guildId) }, user: text(o.userId), server: text(o.guildId) } };
        case "on-member-leave":
            return { event: "member-left", payload: { user: text(o.userId), server: text(o.guildId) } };
        case "on-member-banned":
            return { event: "member-banned", payload: { user: text(o.userId), server: text(o.guildId), reason: maybeId(o.reason) } };
        case "on-voice-state-change":
            return {
                event: "voice-changed",
                payload: {
                    member: { user: text(o.userId), server: text(o.guildId) },
                    user: text(o.userId),
                    channel: maybeId(o.channelId),
                    "previous-channel": maybeId(o.previousChannelId),
                    server: text(o.guildId),
                },
            };
        case "on-role-added":
            return { event: "role-added", payload: roleChange() };
        case "on-role-removed":
            return { event: "role-removed", payload: roleChange() };
        case "on-member-unbanned":
            return { event: "member-unbanned", payload: { user: text(o.userId), server: text(o.guildId) } };
        case "on-nickname-changed":
            return {
                event: "nickname-changed",
                payload: {
                    member: { user: text(o.userId), server: text(o.guildId) },
                    user: text(o.userId),
                    server: text(o.guildId),
                    nickname: maybeId(o.nickname),
                    "previous-nickname": maybeId(o.previousNickname),
                },
            };
        case "on-member-roles-changed":
            return {
                event: "member-roles-changed",
                payload: {
                    member: { user: text(o.userId), server: text(o.guildId) },
                    user: text(o.userId),
                    server: text(o.guildId),
                    added: Array.isArray(o.added) ? o.added.map(text) : [],
                    removed: Array.isArray(o.removed) ? o.removed.map(text) : [],
                },
            };
        case "on-role-created":
            return { event: "role-created", payload: { role: text(o.roleId), name: text(o.name), server: text(o.guildId) } };
        case "on-role-deleted":
            return { event: "role-deleted", payload: { role: text(o.roleId), name: text(o.name), server: text(o.guildId) } };
        case "on-channel-created":
            return { event: "channel-created", payload: channelChange() };
        case "on-channel-deleted":
            return { event: "channel-deleted", payload: channelChange() };
        case "on-guild-joined":
            return { event: "bot-joined-server", payload: { server: text(o.guildId), name: text(o.guildName) } };
        case "on-guild-left":
            return { event: "bot-left-server", payload: { server: text(o.guildId), name: maybeId(o.guildName) } };
        case "on-thread-created":
            return { event: "thread-created", payload: { thread: text(o.threadId), name: text(o.name), channel: text(o.channelId), owner: text(o.ownerId), server: text(o.guildId) } };
        case "on-bot-ready":
            return { event: "bot-ready", payload: { bot: text(o.userId) } };
        case "on-connection-error":
            return { event: "connection-failed", payload: { error: text(o.error) } };
    }
    const command = commands.find((c) => commandTriggerId(c) === trigger);
    if (!command) throw new Error(`The trigger ${trigger} has no Blocks event`);
    const values = o.values ?? {};
    const keys = optionKeys(command);
    return {
        event: commandEventId(command),
        payload: {
            interaction: text(o.interactionId),
            user: text(o.userId),
            channel: text(o.channelId),
            server: maybeId(o.guildId),
            ...Object.fromEntries(command.options.map((option, index) => [keys[index], values[option.name] ?? null])),
        },
    };
}
