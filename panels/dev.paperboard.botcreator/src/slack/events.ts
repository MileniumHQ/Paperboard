// The events a Slack bot's project fires. The session fires each by its id
// with its payload already in the event's shape; a command fires the event
// its id names (commandEventId, the same on every platform).
import { t } from "../lang";
import type { BlockEventDefinition } from "@mileniumhq/paperapi";
import { commandEventId } from "../blocks/events";
import type { FiredEvent } from "../session";
import type { SlashCommandDefinition } from "../types";

/** the most text fields Open Modal takes; their answers are Answer to Field 1 to this */
export const SLACK_MODAL_FIELDS = 10;

const channel = () => ({ type: "slack-channel", name: t("names.channel") } as const);
const user = () => ({ type: "slack-user", name: t("names.user") } as const);
const message = () => ({ type: "slack-message", name: t("names.message") } as const);
const interaction = () => ({ type: "slack-interaction", name: t("names.interaction") } as const);
const channelFilter = { channel: { ...channel(), optional: true } } as const;
const callbackFilter = () => ({ "callback-id": { type: "text", name: t("names.callbackID"), optional: true } } as const);
const messageValues = () => ({
    message: message(),
    text: { type: "text", name: t("names.messageText") },
    author: { type: "slack-user", name: t("names.messageAuthor") },
    channel: channel(),
    thread: { type: "slack-message", name: t("names.thread"), description: t("slack.shared.messageValues.thread.description"), optional: true },
} as const);
const reactionValues = () => ({
    emoji: { type: "text", name: t("names.reactionEmoji"), description: t("descriptions.itsNameAsThumbsup") },
    user: user(),
    message: message(),
    channel: channel(),
} as const);

export const staticEvents = (): BlockEventDefinition[] => ([
    { id: "message-received", name: t("slack.messages.messageReceived.name"), category: t("categories.messages"), icon: "chat", text: t("slack.messages.messageReceived.text"), inputs: channelFilter, filters: { channel: "channel" }, values: messageValues() },
    { id: "message-edited", name: t("slack.messages.messageEdited.name"), category: t("categories.messages"), icon: "edit_note", text: t("slack.messages.messageEdited.text"), inputs: channelFilter, filters: { channel: "channel" }, values: messageValues() },
    {
        id: "message-deleted",
        name: t("slack.messages.messageDeleted.name"),
        category: t("categories.messages"),
        icon: "delete",
        text: t("slack.messages.messageDeleted.text"),
        inputs: channelFilter,
        filters: { channel: "channel" },
        values: { message: message(), channel: channel() },
    },
    {
        id: "bot-mentioned",
        name: t("slack.messages.botMentioned.name"),
        category: t("categories.messages"),
        icon: "alternate_email",
        text: t("slack.messages.botMentioned.text"),
        inputs: channelFilter,
        filters: { channel: "channel" },
        values: messageValues(),
    },
    {
        id: "reaction-added",
        name: t("slack.reactions.reactionAdded.name"),
        category: t("categories.reactions"),
        icon: "add_reaction",
        text: t("slack.reactions.reactionAdded.text"),
        inputs: { emoji: { type: "text", name: t("names.emoji"), optional: true } },
        filters: { emoji: "emoji" },
        values: reactionValues(),
    },
    {
        id: "reaction-removed",
        name: t("slack.reactions.reactionRemoved.name"),
        category: t("categories.reactions"),
        icon: "heart_broken",
        text: t("slack.reactions.reactionRemoved.text"),
        inputs: { emoji: { type: "text", name: t("names.emoji"), optional: true } },
        filters: { emoji: "emoji" },
        values: reactionValues(),
    },
    {
        id: "member-joined",
        name: t("slack.members.memberJoined.name"),
        category: t("categories.members"),
        icon: "person_add",
        text: t("slack.members.memberJoined.text"),
        inputs: channelFilter,
        filters: { channel: "channel" },
        values: { user: user(), channel: channel() },
    },
    {
        id: "member-left",
        name: t("slack.members.memberLeft.name"),
        category: t("categories.members"),
        icon: "person_remove",
        text: t("slack.members.memberLeft.text"),
        inputs: channelFilter,
        filters: { channel: "channel" },
        values: { user: user(), channel: channel() },
    },
    {
        id: "channel-created",
        name: t("slack.channels.channelCreated.name"),
        category: t("categories.channels"),
        icon: "add_comment",
        values: { channel: channel(), name: { type: "text", name: t("names.channelName") }, creator: { type: "slack-user", name: t("slack.channels.channelCreated.values.creator.name") } },
    },
    {
        id: "button-used",
        name: t("slack.buttonsMenus.buttonUsed.name"),
        category: t("categories.buttonsMenus"),
        icon: "touch_app",
        description: t("slack.buttonsMenus.buttonUsed.description"),
        text: t("slack.buttonsMenus.buttonUsed.text"),
        inputs: { "action-id": { type: "text", name: t("names.actionID"), optional: true } },
        filters: { "action-id": "action-id" },
        values: {
            "action-id": { type: "text", name: t("names.actionID") },
            interaction: interaction(),
            user: user(),
            channel: { ...channel(), description: t("slack.shared.noneInModal"), optional: true },
            message: { ...message(), description: t("slack.shared.noneInModal"), optional: true },
        },
    },
    {
        id: "modal-submitted",
        name: t("slack.modals.modalSubmitted.name"),
        category: t("categories.modals"),
        icon: "dynamic_form",
        description: t("descriptions.answerToField1Is"),
        text: t("slack.modals.modalSubmitted.text"),
        inputs: callbackFilter(),
        filters: { "callback-id": "callback-id" },
        values: {
            "callback-id": { type: "text", name: t("names.callbackID") },
            interaction: interaction(),
            user: user(),
            ...Object.fromEntries(
                Array.from({ length: SLACK_MODAL_FIELDS }, (_, i) => [`field-${i + 1}`, { type: "text", name: t("names.answerToField", { number: i + 1 }), description: t("slack.modals.modalSubmitted.values.description"), optional: true }]),
            ),
        },
    },
    {
        id: "shortcut-used",
        name: t("slack.slashCommands.shortcutUsed.name"),
        category: t("categories.slashCommands"),
        icon: "bolt",
        description: t("slack.slashCommands.shortcutUsed.description"),
        text: t("slack.slashCommands.shortcutUsed.text"),
        inputs: callbackFilter(),
        filters: { "callback-id": "callback-id" },
        values: { "callback-id": { type: "text", name: t("names.callbackID") }, interaction: interaction(), user: user() },
    },
    {
        id: "message-shortcut-used",
        name: t("slack.slashCommands.messageShortcutUsed.name"),
        category: t("categories.slashCommands"),
        icon: "more_vert",
        description: t("slack.slashCommands.messageShortcutUsed.description"),
        text: t("slack.slashCommands.messageShortcutUsed.text"),
        inputs: callbackFilter(),
        filters: { "callback-id": "callback-id" },
        values: { "callback-id": { type: "text", name: t("names.callbackID") }, interaction: interaction(), user: user(), message: message(), channel: channel() },
    },
    {
        id: "bot-added",
        name: t("slack.bot.botAdded.name"),
        category: t("categories.bot"),
        icon: "group_add",
        values: { channel: channel(), by: { type: "slack-user", name: t("names.addedBy"), description: t("slack.bot.botAdded.values.by.description"), optional: true } },
    },
    { id: "bot-removed", name: t("slack.bot.botRemoved.name"), category: t("categories.bot"), icon: "group_remove", description: t("slack.bot.botRemoved.description"), values: { channel: channel() } },
    { id: "bot-ready", name: t("slack.bot.botReady.name"), category: t("categories.bot"), icon: "verified", description: t("slack.bot.botReady.description"), values: { bot: { type: "slack-user", name: t("names.botUser") } } },
    { id: "connection-failed", name: t("slack.bot.connectionFailed.name"), category: t("categories.bot"), icon: "error", values: { error: { type: "text", name: t("names.connectionError") } } },
]);

/** The event a saved command starts: whatever was typed after it is its arguments. */
export function commandEvent(command: SlashCommandDefinition): BlockEventDefinition {
    return {
        id: commandEventId(command),
        name: t("slack.commandEvent.name", { name: command.name }),
        category: t("categories.slashCommands"),
        icon: "terminal",
        description: t("slack.commandEvent.description"),
        values: {
            interaction: interaction(),
            user: user(),
            channel: channel(),
            arguments: { type: "text", name: t("names.commandArguments"), description: t("descriptions.emptyWhenNothingFollowedThe") },
        },
    };
}

/** A trigger the session emitted, as the bot's Blocks event. */
export function blockEvent(trigger: string, output: unknown, commands: SlashCommandDefinition[]): FiredEvent {
    const payload = (output ?? {}) as Record<string, unknown>;
    if (trigger === "on-connection-error") return { event: "connection-failed", payload: { error: String(payload.error ?? "") } };
    if (trigger === "on-bot-ready") return { event: "bot-ready", payload };
    if (staticEvents().some((e) => e.id === trigger) || commands.some((c) => commandEventId(c) === trigger)) return { event: trigger, payload };
    throw new Error(`The trigger ${trigger} has no Blocks event`);
}

export function eventName(id: string, commands: SlashCommandDefinition[]): string {
    return [...staticEvents(), ...commands.map(commandEvent)].find((e) => e.id === id)?.name ?? id;
}
