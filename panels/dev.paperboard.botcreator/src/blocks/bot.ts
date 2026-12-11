// One bot's commands and values, bound to its live session. What each
// block does is botOps.ts, discordOps.ts and payloads.ts; this file only
// says what it takes and gives.
import { t } from "../lang";
import type { Client } from "discord.js";
import type { BlockCommandDefinition, BlockSet, BlockValueDefinition, BlocksProjectHandle } from "@mileniumhq/paperapi";
import { InteractionOps, MAX_RECENT_MESSAGES, MessageOps, findMembers, resolveMember } from "../discordOps";
import { MAX_POLL_HOURS, buildModalPayload } from "../payloads";
import { PRESENCE_STATUSES, addRole, banUser, createChannel, createForumPost, createInvite, createRole, createScheduledEvent, deleteChannel, deleteRole, disconnectMember, editChannel, editRole, editThread, setThreadMember, startChannelThread, kickMember, leaveServer, moveMember, removeRole, removeTimeout, sendFile, sendPoll, setActivity, setChannelPermissions, setNickname, showTyping, timeoutMember, unbanUser } from "../botOps";
import type { CommandActivity, CommandUses } from "../commandActivity";
import { GLOBAL_SCOPE, type SlashCommandDefinition } from "../types";
import type { BotStatus } from "./bots";
import { VISIBILITY, choice, contentInputs, unlessZero } from "./builders";
import { commandEventId, staticEvents } from "./events";
import { idOf, messageRef, optionalId, ref } from "./blockTypes";
import { errorMessage } from "@mileniumhq/paperapi";

// ─── one bot's blocks ───────────────────────────────────────────────────────

/** What a bot's blocks run against. */
export interface BotBlocksHost {
    /** the live client, or why there is none */
    client(): Client;
    interactions(): InteractionOps;
    connected(): boolean;
    /** the bot's own user id: its application's id */
    userId(): string;
    status(): BotStatus;
    /** how long it has been online; 0 while it isn't */
    uptime(): number;
    /** its slash commands, as saved */
    commands(): SlashCommandDefinition[];
    /** slash commands used per hour over the last day, counted since Bot Creator started */
    activity(): CommandActivity;
    /** how often a slash command was used since Bot Creator started, and when last; none when it wasn't */
    commandUses(command: SlashCommandDefinition): CommandUses | undefined;
}

export type Inputs = Record<string, any>;
const server = () => ({ type: "server", name: t("names.server"), optional: true, description: t("discord.shared.server.description") } as const);
const reason = () => ({ type: "text", name: t("discord.shared.reason.name"), optional: true, maxLength: 512 } as const);
const channel = () => ({ type: "channel", name: t("names.channel") } as const);
const message = () => ({ type: "message", name: t("names.message") } as const);
const user = () => ({ type: "user", name: t("names.user") } as const);
const role = () => ({ type: "role", name: t("names.role") } as const);
const interaction = () => ({ type: "interaction", name: t("names.interaction") } as const);

async function channelServer(client: Client, channelId: string): Promise<string> {
    const found = await new MessageOps(client).fetchChannel(channelId);
    if (!found.guildId) throw new Error(t("discord.errors.channelIsntInAServer2", { channelId }));
    return found.guildId;
}

function roleServer(client: Client, roleId: string): string {
    for (const guild of client.guilds.cache.values()) {
        if (guild.roles.cache.has(roleId)) return guild.id;
    }
    throw new Error(t("discord.errors.roleIsntInAnyServer", { roleId }));
}

function payload(inputs: Inputs) {
    return { content: inputs.content, embeds: inputs.embeds, components: inputs.components };
}

/** The servers a bot is in; none while it's offline. */
function serversOf(bot: BotBlocksHost): string[] {
    return bot.connected() ? [...bot.client().guilds.cache.keys()] : [];
}

/** The commands, values and events of one bot, bound to it. */
export function botBlocks(bot: BotBlocksHost): BlockSet {
    const ops = () => new MessageOps(bot.client());
    const commands: BlockCommandDefinition<Inputs>[] = [
        // messages
        {
            id: "send-message",
            name: t("discord.messages.sendMessage.name"),
            category: t("categories.messages"),
            icon: "send",
            text: t("discord.messages.sendMessage.text"),
            inputs: { content: { type: "text", name: t("names.content"), maxLength: 2000 }, channel: channel(), ...contentInputs() },
            output: "message",
            run: async (i) => ref(await ops().sendMessage(idOf(i.channel, t("discord.shared.idKinds.channel")), payload(i))),
        },
        {
            id: "reply-to-message",
            name: t("discord.messages.replyToMessage.name"),
            category: t("categories.messages"),
            icon: "reply",
            text: t("discord.messages.replyToMessage.text"),
            inputs: { message: message(), content: { type: "text", name: t("names.content"), maxLength: 2000 }, ...contentInputs() },
            output: "message",
            run: async (i) => {
                const at = messageRef(i.message);
                return ref(await ops().replyMessage(at.channel, at.id, payload(i)));
            },
        },
        {
            id: "send-dm",
            name: t("discord.messages.sendDm.name"),
            category: t("categories.messages"),
            icon: "person",
            description: t("discord.messages.sendDm.description"),
            text: t("discord.messages.sendDm.text"),
            inputs: { content: { type: "text", name: t("names.content"), maxLength: 2000 }, user: user(), ...contentInputs() },
            output: "message",
            run: async (i) => ref(await ops().dmMessage(idOf(i.user, t("discord.shared.idKinds.user")), payload(i))),
        },
        {
            id: "edit-message",
            name: t("discord.messages.editMessage.name"),
            category: t("categories.messages"),
            icon: "edit",
            description: t("discord.messages.editMessage.description"),
            text: t("discord.messages.editMessage.text"),
            inputs: { message: message(), content: { type: "text", name: t("names.content"), optional: true, maxLength: 2000 }, ...contentInputs() },
            run: async (i) => {
                const at = messageRef(i.message);
                await ops().edit(at.channel, at.id, payload(i));
            },
        },
        {
            id: "delete-message",
            name: t("discord.messages.deleteMessage.name"),
            category: t("categories.messages"),
            icon: "delete",
            text: t("discord.messages.deleteMessage.text"),
            inputs: { message: message() },
            run: async (i) => {
                const at = messageRef(i.message);
                await ops().delete(at.channel, at.id);
            },
        },
        {
            id: "purge-messages",
            name: t("discord.messages.purgeMessages.name"),
            category: t("categories.messages"),
            icon: "delete_sweep",
            description: t("discord.messages.purgeMessages.description"),
            text: t("discord.messages.purgeMessages.text"),
            inputs: { count: { type: "number", name: t("names.count"), integer: true, min: 1, max: 100 }, channel: channel() },
            output: "number",
            outputName: t("discord.messages.purgeMessages.output"),
            run: (i) => ops().bulkDelete(idOf(i.channel, t("discord.shared.idKinds.channel")), i.count),
        },
        {
            id: "pin-message",
            name: t("discord.messages.pinMessage.name"),
            category: t("categories.messages"),
            icon: "push_pin",
            text: t("discord.messages.pinMessage.text"),
            inputs: { message: message() },
            run: async (i) => {
                const at = messageRef(i.message);
                await ops().pin(at.channel, at.id);
            },
        },
        {
            id: "unpin-message",
            name: t("discord.messages.unpinMessage.name"),
            category: t("categories.messages"),
            icon: "keep_off",
            text: t("discord.messages.unpinMessage.text"),
            inputs: { message: message() },
            run: async (i) => {
                const at = messageRef(i.message);
                await ops().unpin(at.channel, at.id);
            },
        },
        {
            id: "crosspost-message",
            name: t("discord.messages.crosspostMessage.name"),
            category: t("categories.messages"),
            icon: "podcasts",
            description: t("discord.messages.crosspostMessage.description"),
            text: t("discord.messages.crosspostMessage.text"),
            inputs: { message: message() },
            run: async (i) => {
                const at = messageRef(i.message);
                await ops().crosspost(at.channel, at.id);
            },
        },
        {
            id: "send-poll",
            name: t("discord.messages.sendPoll.name"),
            category: t("categories.messages"),
            icon: "ballot",
            text: t("discord.messages.sendPoll.text"),
            inputs: {
                question: { type: "text", name: t("names.question"), maxLength: 300 },
                channel: channel(),
                answers: { type: "list<text>", name: t("names.answers") },
                hours: { type: "number", name: t("names.hours"), integer: true, min: 1, max: MAX_POLL_HOURS },
                multiple: { type: "boolean", name: t("names.answersEach"), choices: [choice(t("choices.oneAnswerEach"), false), choice(t("choices.severalAnswersEach"), true)] },
            },
            output: "message",
            run: async (i) => ref(await sendPoll(bot.client(), { channel: idOf(i.channel, t("discord.shared.idKinds.channel")), question: i.question, answers: i.answers, hours: i.hours, multiple: i.multiple })),
        },
        {
            id: "send-file",
            name: t("discord.messages.sendFile.name"),
            category: t("categories.messages"),
            icon: "attach_file",
            description: t("discord.messages.sendFile.description"),
            text: t("discord.messages.sendFile.text"),
            inputs: {
                url: { type: "url", name: t("names.link") },
                channel: channel(),
                name: { type: "text", name: t("discord.messages.sendFile.inputs.name.name"), optional: true },
                content: { type: "text", name: t("names.content"), optional: true, maxLength: 2000 },
            },
            output: "message",
            run: async (i) => ref(await sendFile(() => bot.client(), { channel: idOf(i.channel, t("discord.shared.idKinds.channel")), url: i.url, name: i.name, content: i.content })),
        },
        {
            id: "show-typing",
            name: t("discord.messages.showTyping.name"),
            category: t("categories.messages"),
            icon: "more_horiz",
            description: t("discord.messages.showTyping.description"),
            text: t("discord.messages.showTyping.text"),
            inputs: { channel: channel() },
            run: (i) => showTyping(bot.client(), idOf(i.channel, t("discord.shared.idKinds.channel"))),
        },
        // reactions
        {
            id: "add-reaction",
            name: t("discord.reactions.addReaction.name"),
            category: t("categories.reactions"),
            icon: "add_reaction",
            text: t("discord.reactions.addReaction.text"),
            inputs: { message: message(), emoji: { type: "text", name: t("names.emoji") } },
            run: async (i) => {
                const at = messageRef(i.message);
                await ops().react(at.channel, at.id, i.emoji);
            },
        },
        {
            id: "remove-reaction",
            name: t("discord.reactions.removeReaction.name"),
            category: t("categories.reactions"),
            icon: "heart_broken",
            description: t("discord.reactions.removeReaction.description"),
            text: t("discord.reactions.removeReaction.text"),
            inputs: { emoji: { type: "text", name: t("names.emoji") }, message: message(), user: { ...user(), optional: true } },
            run: async (i) => {
                const at = messageRef(i.message);
                await ops().removeReaction(at.channel, at.id, i.emoji, optionalId(i.user, t("discord.shared.idKinds.user")));
            },
        },
        // interactions
        {
            id: "respond-to-interaction",
            name: t("discord.responses.respondToInteraction.name"),
            category: t("categories.responses"),
            icon: "reply",
            description: t("discord.responses.respondToInteraction.description"),
            text: t("discord.responses.respondToInteraction.text"),
            inputs: {
                interaction: interaction(),
                content: { type: "text", name: t("names.content"), optional: true, maxLength: 2000 },
                ...contentInputs(),
                ephemeral: { type: "boolean", name: t("names.visibility"), choices: VISIBILITY() },
            },
            run: async (i) => {
                await bot.interactions().respond(i.interaction, { ...payload(i), ephemeral: i.ephemeral });
            },
        },
        {
            id: "follow-up-interaction",
            name: t("discord.responses.followUpInteraction.name"),
            category: t("categories.responses"),
            icon: "forward",
            description: t("discord.responses.followUpInteraction.description"),
            text: t("discord.responses.followUpInteraction.text"),
            inputs: {
                interaction: interaction(),
                content: { type: "text", name: t("names.content"), optional: true, maxLength: 2000 },
                ...contentInputs(),
                ephemeral: { type: "boolean", name: t("names.visibility"), choices: VISIBILITY() },
            },
            output: "message",
            run: async (i) => {
                const sent = await bot.interactions().followUpMessage(i.interaction, { ...payload(i), ephemeral: i.ephemeral });
                return { id: sent.id, channel: sent.channelId };
            },
        },
        {
            id: "show-modal",
            name: t("discord.modals.showModal.name"),
            category: t("categories.modals"),
            icon: "dynamic_form",
            description: t("discord.modals.showModal.description"),
            text: t("discord.modals.showModal.text"),
            inputs: {
                title: { type: "text", name: t("names.title"), maxLength: 45 },
                "modal-id": { type: "text", name: t("names.modalID"), maxLength: 100 },
                fields: { type: "list<text-field>", name: t("names.textFields") },
                interaction: interaction(),
            },
            run: async (i) => {
                await bot.interactions().showModal(i.interaction, await buildModalPayload({ title: i.title, modalId: i["modal-id"], fields: i.fields }));
            },
        },
        // channels
        {
            id: "create-channel",
            name: t("discord.channels.createChannel.name"),
            category: t("categories.channels"),
            icon: "add_comment",
            description: t("discord.channels.createChannel.description"),
            text: t("discord.channels.createChannel.text"),
            inputs: {
                kind: { type: "text", name: t("names.kind"), choices: [choice(t("discord.channels.createChannel.inputs.kind.choices.text"), "text"), choice(t("discord.channels.createChannel.inputs.kind.choices.voice"), "voice"), choice(t("discord.channels.createChannel.inputs.kind.choices.announcement"), "announcement"), choice(t("discord.channels.createChannel.inputs.kind.choices.category"), "category")] },
                name: { type: "text", name: t("names.name"), maxLength: 100 },
                server: server(),
                topic: { type: "text", name: t("names.topic"), optional: true, maxLength: 1024 },
            },
            output: "channel",
            run: async (i) => (await createChannel(bot.client(), { name: i.name, kind: i.kind, topic: i.topic, guildId: optionalId(i.server, t("discord.shared.idKinds.server")) })).id,
        },
        {
            id: "delete-channel",
            name: t("discord.channels.deleteChannel.name"),
            category: t("categories.channels"),
            icon: "delete_forever",
            text: t("discord.channels.deleteChannel.text"),
            dangerous: true,
            inputs: { channel: channel() },
            run: (i) => deleteChannel(bot.client(), idOf(i.channel, t("discord.shared.idKinds.channel"))),
        },
        {
            id: "rename-channel",
            name: t("discord.channels.renameChannel.name"),
            category: t("categories.channels"),
            icon: "edit",
            description: t("discord.channels.renameChannel.description"),
            text: t("discord.channels.renameChannel.text"),
            inputs: { channel: channel(), name: { type: "text", name: t("names.name"), maxLength: 100 } },
            run: (i) => editChannel(bot.client(), idOf(i.channel, t("discord.shared.idKinds.channel")), { name: i.name }),
        },
        {
            id: "set-channel-topic",
            name: t("discord.channels.setChannelTopic.name"),
            category: t("categories.channels"),
            icon: "subject",
            description: t("descriptions.anEmptyTopicClearsIt"),
            text: t("discord.channels.setChannelTopic.text"),
            inputs: { channel: channel(), topic: { type: "text", name: t("names.topic"), optional: true, maxLength: 1024 } },
            run: (i) => editChannel(bot.client(), idOf(i.channel, t("discord.shared.idKinds.channel")), { topic: i.topic ?? "" }),
        },
        {
            id: "set-slowmode",
            name: t("discord.channels.setSlowmode.name"),
            category: t("categories.channels"),
            icon: "hourglass",
            description: t("discord.channels.setSlowmode.description"),
            text: t("discord.channels.setSlowmode.text"),
            inputs: { channel: channel(), seconds: { type: "number", name: t("discord.channels.setSlowmode.inputs.seconds.name"), integer: true, min: 0, max: 21_600 } },
            run: (i) => editChannel(bot.client(), idOf(i.channel, t("discord.shared.idKinds.channel")), { slowmode: i.seconds }),
        },
        {
            id: "set-channel-permissions",
            name: t("discord.channels.setChannelPermissions.name"),
            category: t("categories.channels"),
            icon: "lock",
            description: t("discord.channels.setChannelPermissions.description"),
            text: t("discord.channels.setChannelPermissions.text"),
            inputs: {
                channel: channel(),
                allow: { type: "list<text>", name: t("discord.channels.setChannelPermissions.inputs.allow.name"), optional: true },
                deny: { type: "list<text>", name: t("discord.channels.setChannelPermissions.inputs.deny.name"), optional: true },
                reset: { type: "list<text>", name: t("discord.channels.setChannelPermissions.inputs.reset.name"), optional: true },
                target: { type: "text", name: t("discord.channels.setChannelPermissions.inputs.target.name") },
                reason: reason(),
            },
            run: (i) => {
                const target = String(i.target).trim();
                return setChannelPermissions(bot.client(), {
                    allow: i.allow,
                    deny: i.deny,
                    reset: i.reset,
                    reason: i.reason,
                    channel: idOf(i.channel, t("discord.shared.idKinds.channel")),
                    target: target.toLowerCase() === "everyone" || target === "@everyone" ? target : idOf(target, t("discord.shared.idKinds.roleOrUser")),
                });
            },
        },
        {
            id: "create-invite",
            name: t("discord.channels.createInvite.name"),
            category: t("categories.channels"),
            icon: "link",
            description: t("discord.channels.createInvite.description"),
            text: t("discord.channels.createInvite.text"),
            inputs: { channel: channel(), uses: { type: "number", name: t("discord.channels.createInvite.inputs.uses.name"), integer: true, min: 0, max: 100 } },
            output: "url",
            outputName: t("discord.channels.createInvite.output"),
            run: (i) => createInvite(bot.client(), idOf(i.channel, t("discord.shared.idKinds.channel")), i.uses),
        },
        {
            id: "create-thread",
            name: t("discord.threads.createThread.name"),
            category: t("categories.threads"),
            icon: "forum",
            text: t("discord.threads.createThread.text"),
            inputs: { name: { type: "text", name: t("names.name"), maxLength: 100 }, message: message() },
            output: "channel",
            run: async (i) => {
                const at = messageRef(i.message);
                return ops().startThread(at.channel, at.id, i.name);
            },
        },
        {
            id: "edit-thread",
            name: t("discord.threads.editThread.name"),
            category: t("categories.threads"),
            icon: "forum",
            description: t("discord.threads.editThread.description"),
            text: t("discord.threads.editThread.text"),
            inputs: {
                thread: { type: "channel", name: t("names.thread") },
                archived: { type: "boolean", name: t("discord.threads.editThread.inputs.archived.name"), choices: [choice(t("discord.threads.editThread.inputs.archived.choices.archived"), true), choice(t("discord.threads.editThread.inputs.archived.choices.open"), false)] },
                locked: { type: "boolean", name: t("discord.threads.editThread.inputs.locked.name"), choices: [choice(t("discord.threads.editThread.inputs.locked.choices.unlocked"), false), choice(t("discord.threads.editThread.inputs.locked.choices.locked"), true)] },
            },
            run: (i) => editThread(bot.client(), idOf(i.thread, t("discord.shared.idKinds.thread")), { archived: i.archived, locked: i.locked }),
        },
        {
            id: "start-channel-thread",
            name: t("discord.threads.startChannelThread.name"),
            category: t("categories.threads"),
            icon: "add_comment",
            description: t("discord.threads.startChannelThread.description"),
            text: t("discord.threads.startChannelThread.text"),
            inputs: {
                visibility: { type: "boolean", name: t("discord.threads.startChannelThread.inputs.visibility.name"), choices: [choice(t("discord.threads.startChannelThread.inputs.visibility.choices.public"), false), choice(t("discord.threads.startChannelThread.inputs.visibility.choices.private"), true)] },
                name: { type: "text", name: t("names.name"), maxLength: 100 },
                channel: channel(),
            },
            output: "channel",
            outputName: t("discord.threads.startChannelThread.output"),
            run: (i) => startChannelThread(bot.client(), idOf(i.channel, t("discord.shared.idKinds.channel")), { name: i.name, private: i.visibility }),
        },
        {
            id: "create-forum-post",
            name: t("discord.threads.createForumPost.name"),
            category: t("categories.threads"),
            icon: "forum",
            description: t("discord.threads.createForumPost.description"),
            text: t("discord.threads.createForumPost.text"),
            inputs: {
                title: { type: "text", name: t("names.title"), maxLength: 100 },
                forum: { type: "channel", name: t("discord.threads.createForumPost.inputs.forum.name") },
                content: { type: "text", name: t("names.content"), maxLength: 2000 },
                ...contentInputs(),
            },
            output: "channel",
            outputName: t("discord.threads.createForumPost.output"),
            run: (i) => createForumPost(bot.client(), idOf(i.forum, t("discord.shared.idKinds.forum")), i.title, payload(i)),
        },
        {
            id: "add-thread-member",
            name: t("discord.threads.addThreadMember.name"),
            category: t("categories.threads"),
            icon: "person_add",
            text: t("discord.threads.addThreadMember.text"),
            inputs: { user: user(), thread: { type: "channel", name: t("names.thread") } },
            run: (i) => setThreadMember(bot.client(), idOf(i.thread, t("discord.shared.idKinds.thread")), idOf(i.user, t("discord.shared.idKinds.user")), true),
        },
        {
            id: "remove-thread-member",
            name: t("discord.threads.removeThreadMember.name"),
            category: t("categories.threads"),
            icon: "person_remove",
            text: t("discord.threads.removeThreadMember.text"),
            inputs: { user: user(), thread: { type: "channel", name: t("names.thread") } },
            run: (i) => setThreadMember(bot.client(), idOf(i.thread, t("discord.shared.idKinds.thread")), idOf(i.user, t("discord.shared.idKinds.user")), false),
        },
        // members
        {
            id: "kick-member",
            name: t("discord.members.kickMember.name"),
            category: t("categories.members"),
            icon: "logout",
            text: t("discord.members.kickMember.text"),
            inputs: { user: user(), server: server(), reason: reason() },
            run: (i) => kickMember(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), i.reason, optionalId(i.server, t("discord.shared.idKinds.server"))),
        },
        {
            id: "ban-user",
            name: t("discord.members.banUser.name"),
            category: t("categories.members"),
            icon: "block",
            text: t("discord.members.banUser.text"),
            dangerous: true,
            inputs: { user: user(), server: server(), days: { type: "number", name: t("discord.members.banUser.inputs.days.name"), integer: true, min: 0, max: 7 }, reason: reason() },
            run: (i) => banUser(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), { deleteDays: i.days, reason: i.reason, guildId: optionalId(i.server, t("discord.shared.idKinds.server")) }),
        },
        {
            id: "unban-user",
            name: t("discord.members.unbanUser.name"),
            category: t("categories.members"),
            icon: "person_remove",
            text: t("discord.members.unbanUser.text"),
            inputs: { user: user(), server: server() },
            run: (i) => unbanUser(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), optionalId(i.server, t("discord.shared.idKinds.server"))),
        },
        {
            id: "timeout-member",
            name: t("discord.members.timeoutMember.name"),
            category: t("categories.members"),
            icon: "timer",
            description: t("discord.members.timeoutMember.description"),
            text: t("discord.members.timeoutMember.text"),
            inputs: { user: user(), server: server(), minutes: { type: "number", name: t("names.minutes"), integer: true, min: 1, max: 40_320 }, reason: reason() },
            run: (i) => timeoutMember(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), { minutes: i.minutes, reason: i.reason, guildId: optionalId(i.server, t("discord.shared.idKinds.server")) }),
        },
        {
            id: "remove-timeout",
            name: t("discord.members.removeTimeout.name"),
            category: t("categories.members"),
            icon: "timer_off",
            text: t("discord.members.removeTimeout.text"),
            inputs: { user: user(), server: server(), reason: reason() },
            run: (i) => removeTimeout(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), i.reason, optionalId(i.server, t("discord.shared.idKinds.server"))),
        },
        {
            id: "set-nickname",
            name: t("discord.members.setNickname.name"),
            category: t("categories.members"),
            icon: "edit",
            description: t("discord.members.setNickname.description"),
            text: t("discord.members.setNickname.text"),
            inputs: { user: user(), server: server(), nickname: { type: "text", name: t("names.nickname"), optional: true, maxLength: 32 }, reason: reason() },
            run: (i) => setNickname(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), { nickname: i.nickname, reason: i.reason, guildId: optionalId(i.server, t("discord.shared.idKinds.server")) }),
        },
        {
            id: "move-member",
            name: t("discord.members.moveMember.name"),
            category: t("categories.members"),
            icon: "swap_horiz",
            description: t("discord.members.moveMember.description"),
            text: t("discord.members.moveMember.text"),
            inputs: { user: user(), channel: { type: "channel", name: t("names.voiceChannel") } },
            run: async (i) => {
                const to = idOf(i.channel, t("discord.shared.idKinds.channel"));
                await moveMember(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), to, await channelServer(bot.client(), to));
            },
        },
        {
            id: "disconnect-member",
            name: t("discord.members.disconnectMember.name"),
            category: t("categories.members"),
            icon: "voice_over_off",
            text: t("discord.members.disconnectMember.text"),
            inputs: { user: user(), server: server() },
            run: (i) => disconnectMember(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), optionalId(i.server, t("discord.shared.idKinds.server"))),
        },
        // roles
        {
            id: "add-role",
            name: t("discord.roles.addRole.name"),
            category: t("categories.roles"),
            icon: "how_to_reg",
            text: t("discord.roles.addRole.text"),
            inputs: { role: role(), user: user() },
            run: (i) => {
                const id = idOf(i.role, t("discord.shared.idKinds.role"));
                return addRole(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), id, roleServer(bot.client(), id));
            },
        },
        {
            id: "remove-role",
            name: t("discord.roles.removeRole.name"),
            category: t("categories.roles"),
            icon: "do_not_disturb_on",
            text: t("discord.roles.removeRole.text"),
            inputs: { role: role(), user: user() },
            run: (i) => {
                const id = idOf(i.role, t("discord.shared.idKinds.role"));
                return removeRole(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), id, roleServer(bot.client(), id));
            },
        },
        {
            id: "create-role",
            name: t("discord.roles.createRole.name"),
            category: t("categories.roles"),
            icon: "add_moderator",
            text: t("discord.roles.createRole.text"),
            inputs: { name: { type: "text", name: t("names.name"), maxLength: 100 }, color: { type: "color", name: t("names.color"), optional: true }, server: server() },
            output: "role",
            run: async (i) => (await createRole(bot.client(), { name: i.name, color: i.color, guildId: optionalId(i.server, t("discord.shared.idKinds.server")) })).id,
        },
        {
            id: "delete-role",
            name: t("discord.roles.deleteRole.name"),
            category: t("categories.roles"),
            icon: "remove_moderator",
            text: t("discord.roles.deleteRole.text"),
            dangerous: true,
            inputs: { role: role() },
            run: (i) => {
                const id = idOf(i.role, t("discord.shared.idKinds.role"));
                return deleteRole(bot.client(), id, roleServer(bot.client(), id));
            },
        },
        {
            id: "rename-role",
            name: t("discord.roles.renameRole.name"),
            category: t("categories.roles"),
            icon: "edit",
            text: t("discord.roles.renameRole.text"),
            inputs: { role: role(), name: { type: "text", name: t("names.name"), maxLength: 100 } },
            run: (i) => {
                const id = idOf(i.role, t("discord.shared.idKinds.role"));
                return editRole(bot.client(), id, { name: i.name, guildId: roleServer(bot.client(), id) });
            },
        },
        {
            id: "set-role-color",
            name: t("discord.roles.setRoleColor.name"),
            category: t("categories.roles"),
            icon: "palette",
            text: t("discord.roles.setRoleColor.text"),
            inputs: { role: role(), color: { type: "color", name: t("names.color") } },
            run: (i) => {
                const id = idOf(i.role, t("discord.shared.idKinds.role"));
                return editRole(bot.client(), id, { color: i.color, guildId: roleServer(bot.client(), id) });
            },
        },
        {
            id: "set-role-display",
            name: t("discord.roles.setRoleDisplay.name"),
            category: t("categories.roles"),
            icon: "workspace_premium",
            text: t("discord.roles.setRoleDisplay.text"),
            inputs: {
                role: role(),
                hoist: { type: "boolean", name: t("discord.roles.setRoleDisplay.inputs.hoist.name"), choices: [choice(t("discord.roles.setRoleDisplay.inputs.hoist.choices.apart"), true), choice(t("discord.roles.setRoleDisplay.inputs.hoist.choices.withEveryone"), false)] },
                mentionable: { type: "boolean", name: t("discord.roles.setRoleDisplay.inputs.mentionable.name"), choices: [choice(t("discord.roles.setRoleDisplay.inputs.mentionable.choices.mentionableByAnyone"), true), choice(t("discord.roles.setRoleDisplay.inputs.mentionable.choices.notMentionable"), false)] },
            },
            run: (i) => {
                const id = idOf(i.role, t("discord.shared.idKinds.role"));
                return editRole(bot.client(), id, { hoist: i.hoist, mentionable: i.mentionable, guildId: roleServer(bot.client(), id) });
            },
        },
        // the server
        {
            id: "create-event",
            name: t("discord.server.createEvent.name"),
            category: t("categories.server"),
            icon: "event",
            description: t("discord.server.createEvent.description"),
            text: t("discord.server.createEvent.text"),
            inputs: {
                name: { type: "text", name: t("names.name"), maxLength: 100 },
                start: { type: "timestamp", name: t("discord.server.createEvent.inputs.start.name") },
                end: { type: "timestamp", name: t("discord.server.createEvent.inputs.end.name"), optional: true },
                channel: { type: "channel", name: t("names.voiceChannel"), optional: true },
                location: { type: "text", name: t("discord.server.createEvent.inputs.location.name"), optional: true, maxLength: 100 },
                server: server(),
                description: { type: "text", name: t("names.description"), optional: true, maxLength: 1000 },
            },
            output: "url",
            outputName: t("discord.server.createEvent.output"),
            run: (i) =>
                createScheduledEvent(bot.client(), {
                    name: i.name,
                    start: i.start,
                    end: unlessZero(i.end),
                    channel: optionalId(i.channel, t("discord.shared.idKinds.channel")),
                    location: i.location,
                    description: i.description,
                    guildId: optionalId(i.server, t("discord.shared.idKinds.server")),
                }),
        },
        {
            id: "leave-server",
            name: t("discord.server.leaveServer.name"),
            category: t("categories.server"),
            icon: "domain_disabled",
            description: t("discord.server.leaveServer.description"),
            text: t("discord.server.leaveServer.text"),
            dangerous: true,
            inputs: { server: { type: "server", name: t("names.server") } },
            run: (i) => leaveServer(bot.client(), idOf(i.server, t("discord.shared.idKinds.server"))),
        },
        // the bot
        {
            id: "set-activity",
            name: t("discord.bot.setActivity.name"),
            category: t("categories.bot"),
            icon: "tune",
            text: t("discord.bot.setActivity.text"),
            inputs: {
                activity: { type: "text", name: t("discord.bot.setActivity.inputs.activity.name"), maxLength: 128 },
                status: {
                    type: "text",
                    name: t("names.status"),
                    choices: PRESENCE_STATUSES.map((s) => choice(s === "dnd" ? "Do Not Disturb" : s.charAt(0).toUpperCase() + s.slice(1), s)),
                },
            },
            run: (i) => setActivity(bot.client(), i.activity, i.status),
        },
    ];

    const servers = () => serversOf(bot);
    const commandLabel = (command: SlashCommandDefinition) => (command.scope === GLOBAL_SCOPE ? `/${command.name}` : t("discord.slashCommands.commandInServer", { name: command.name }));
    // by its event's id: like the event, it names the same command after it's made again
    const slashCommandInput = {
        type: "text",
        name: t("names.slashCommand"),
        choices: () => bot.commands().map((command) => choice(commandLabel(command), commandEventId(command))),
    } as const;
    const slashCommandOf = (value: unknown): SlashCommandDefinition => {
        const found = bot.commands().find((command) => commandEventId(command) === value);
        if (!found) throw new Error(t("discord.errors.theBotHasNoSuch"));
        return found;
    };
    const values: BlockValueDefinition<Inputs>[] = [
        { id: "connected", name: t("discord.bot.connected.name"), category: t("categories.bot"), icon: "wifi", description: t("discord.bot.connected.description"), type: "boolean", changes: true, read: () => bot.connected() },
        { id: "servers", name: t("names.servers"), category: t("categories.bot"), icon: "dns", description: t("discord.bot.servers.description"), type: "list<server>", changes: true, read: servers },
        { id: "server-count", name: t("names.serverCount"), category: t("categories.bot"), icon: "tag", type: "number", changes: true, read: () => servers().length },
        { id: "bot-user", name: t("names.botUser"), category: t("categories.bot"), icon: "smart_toy", description: t("discord.bot.botUser.description"), type: "user", read: () => bot.userId() },
        {
            id: "latency",
            name: t("discord.bot.latency.name"),
            category: t("categories.bot"),
            icon: "speed",
            description: t("discord.bot.latency.description"),
            type: "duration",
            read: () => {
                const ping = bot.client().ws.ping;
                if (!(ping >= 0)) throw new Error(t("discord.errors.discordHasntAnsweredTheBots"));
                return ping;
            },
        },
        {
            id: "status",
            name: t("names.status"),
            category: t("categories.bot"),
            icon: "radio_button_checked",
            description: t("descriptions.onlineConnectingOfflineOrTurned"),
            type: "text",
            changes: true,
            read: () => bot.status(),
        },
        { id: "uptime", name: t("names.uptime"), category: t("categories.bot"), icon: "timer", description: t("descriptions.howLongTheBotHas"), type: "duration", read: () => bot.uptime() },
        {
            id: "commands-last-day",
            name: t("names.slashCommandsUsedToday"),
            category: t("categories.slashCommands"),
            icon: "bar_chart",
            description: t("descriptions.slashCommandsUsedInThe"),
            type: "number",
            read: () => bot.activity().total,
        },
        {
            id: "command-uses",
            name: t("names.timesASlashCommandWasUsed"),
            category: t("categories.slashCommands"),
            icon: "tag",
            description: t("descriptions.countedSinceBotCreatorStarted"),
            text: t("discord.slashCommands.commandUses.text"),
            inputs: { command: slashCommandInput },
            type: "number",
            read: (i) => bot.commandUses(slashCommandOf(i.command))?.count ?? 0,
        },
        {
            id: "command-last-used",
            name: t("names.whenASlashCommandWasLastUsed"),
            category: t("categories.slashCommands"),
            icon: "history",
            description: t("descriptions.sinceBotCreatorStarted"),
            text: t("discord.slashCommands.commandLastUsed.text"),
            inputs: { command: slashCommandInput },
            type: "timestamp",
            read: (i) => {
                const command = slashCommandOf(i.command);
                const uses = bot.commandUses(command);
                if (!uses) throw new Error(t("discord.errors.hasntBeenUsedSinceBot", { name: command.name }));
                return uses.last;
            },
        },
        {
            id: "message",
            name: t("discord.messages.message.name"),
            category: t("categories.messages"),
            icon: "chat",
            text: t("discord.messages.message.text"),
            inputs: { id: { type: "text", name: t("names.iD") }, channel: channel() },
            type: "message",
            read: async (i) => ref(await new MessageOps(bot.client()).fetchMessage(idOf(i.channel, t("discord.shared.idKinds.channel")), idOf(i.id, t("discord.shared.idKinds.message")))),
        },
        {
            id: "recent-messages",
            name: t("discord.messages.recentMessages.name"),
            category: t("categories.messages"),
            icon: "forum",
            description: t("discord.messages.recentMessages.description"),
            text: t("discord.messages.recentMessages.text"),
            inputs: { count: { type: "number", name: t("names.count"), integer: true, min: 1, max: MAX_RECENT_MESSAGES }, channel: channel() },
            type: "list<message>",
            read: async (i) => {
                const at = idOf(i.channel, t("discord.shared.idKinds.channel"));
                return (await ops().recent(at, i.count)).map((m) => ({ id: m.id, channel: at }));
            },
        },
        {
            id: "member",
            name: t("names.member"),
            category: t("categories.members"),
            icon: "badge",
            text: t("discord.members.member.text"),
            inputs: { user: user(), server: server() },
            type: "member",
            read: async (i) => {
                const member = await resolveMember(bot.client(), idOf(i.user, t("discord.shared.idKinds.user")), optionalId(i.server, t("discord.shared.idKinds.server")));
                return { user: member.id, server: member.guild.id };
            },
        },
        {
            id: "find-members",
            name: t("discord.members.findMembers.name"),
            category: t("categories.members"),
            icon: "person_search",
            description: t("discord.members.findMembers.description"),
            text: t("discord.members.findMembers.text"),
            inputs: { name: { type: "text", name: t("names.name") }, server: { ...server(), description: t("discord.members.findMembers.inputs.server.description") } },
            type: "list<member>",
            read: async (i) =>
                (await findMembers(bot.client(), i.name, optionalId(i.server, t("discord.shared.idKinds.server")))).map((m) => ({ user: m.userId, server: m.guildId })),
        },
    ];
    return { commands, values, events: staticEvents() };
}

// ─── saying when values change ──────────────────────────────────────────────

/**
 * Tells Blocks which of the bot's changing values changed, each time the
 * session says something about it did: call the result then.
 */
export function valueChanges(blocks: BlocksProjectHandle, bot: BotBlocksHost, noteProblem: (text: string) => void): () => void {
    const read = () => ({ connected: bot.connected(), status: bot.status(), servers: serversOf(bot) });
    let last = read();
    return () => {
        const next = read();
        const changed = [
            ...(next.connected !== last.connected ? ["connected"] : []),
            ...(next.status !== last.status ? ["status"] : []),
            ...(next.servers.join() !== last.servers.join() ? ["servers"] : []),
            ...(next.servers.length !== last.servers.length ? ["server-count"] : []),
        ];
        last = next;
        for (const value of changed) {
            blocks.changed(value).catch((err) => noteProblem(t("discord.errors.theChangeToDidNot", { value, error: errorMessage(err) })));
        }
    };
}
