// The events a Slack bot's project fires. The session fires each by its id
// with its payload already in the event's shape; a command fires the event
// its id names (commandEventId, the same on every platform).
import type { BlockEventDefinition } from "@mileniumhq/paperapi";
import { commandEventId } from "../blocks/events";
import type { FiredEvent } from "../session";
import type { SlashCommandDefinition } from "../types";

/** the most text fields Open Modal takes; their answers are Answer to Field 1 to this */
export const SLACK_MODAL_FIELDS = 10;

const channel = { type: "slack-channel", name: "Channel" } as const;
const user = { type: "slack-user", name: "User" } as const;
const message = { type: "slack-message", name: "Message" } as const;
const interaction = { type: "slack-interaction", name: "Interaction" } as const;
const channelFilter = { channel: { ...channel, optional: true } } as const;
const callbackFilter = { "callback-id": { type: "text", name: "Callback ID", optional: true } } as const;
const messageValues = {
    message,
    text: { type: "text", name: "Message Text" },
    author: { type: "slack-user", name: "Message Author" },
    channel,
    thread: { type: "slack-message", name: "Thread", description: "The message the thread started from; none outside a thread", optional: true },
} as const;
const reactionValues = {
    emoji: { type: "text", name: "Reaction Emoji", description: "Its name, as thumbsup" },
    user,
    message,
    channel,
} as const;

export const staticEvents: BlockEventDefinition[] = [
    { id: "message-received", name: "When a Message Is Received", category: "Messages", icon: "chat", text: "When a message is received in {channel}", inputs: channelFilter, filters: { channel: "channel" }, values: messageValues },
    { id: "message-edited", name: "When a Message Is Edited", category: "Messages", icon: "edit_note", text: "When a message is edited in {channel}", inputs: channelFilter, filters: { channel: "channel" }, values: messageValues },
    {
        id: "message-deleted",
        name: "When a Message Is Deleted",
        category: "Messages",
        icon: "delete",
        text: "When a message is deleted in {channel}",
        inputs: channelFilter,
        filters: { channel: "channel" },
        values: { message, channel },
    },
    {
        id: "bot-mentioned",
        name: "When the Bot Is Mentioned",
        category: "Messages",
        icon: "alternate_email",
        text: "When the bot is mentioned in {channel}",
        inputs: channelFilter,
        filters: { channel: "channel" },
        values: messageValues,
    },
    {
        id: "reaction-added",
        name: "When a Reaction Is Added",
        category: "Reactions",
        icon: "add_reaction",
        text: "When {emoji} is added to a message",
        inputs: { emoji: { type: "text", name: "Emoji", optional: true } },
        filters: { emoji: "emoji" },
        values: reactionValues,
    },
    {
        id: "reaction-removed",
        name: "When a Reaction Is Removed",
        category: "Reactions",
        icon: "heart_broken",
        text: "When {emoji} is removed from a message",
        inputs: { emoji: { type: "text", name: "Emoji", optional: true } },
        filters: { emoji: "emoji" },
        values: reactionValues,
    },
    {
        id: "member-joined",
        name: "When a Member Joins a Channel",
        category: "Members",
        icon: "person_add",
        text: "When a member joins {channel}",
        inputs: channelFilter,
        filters: { channel: "channel" },
        values: { user, channel },
    },
    {
        id: "member-left",
        name: "When a Member Leaves a Channel",
        category: "Members",
        icon: "person_remove",
        text: "When a member leaves {channel}",
        inputs: channelFilter,
        filters: { channel: "channel" },
        values: { user, channel },
    },
    {
        id: "channel-created",
        name: "When a Channel Is Created",
        category: "Channels",
        icon: "add_comment",
        values: { channel, name: { type: "text", name: "Channel Name" }, creator: { type: "slack-user", name: "Channel Creator" } },
    },
    {
        id: "button-used",
        name: "When a Button Is Used",
        category: "Buttons & Menus",
        icon: "touch_app",
        description: "A click on a button of a message this bot sent. Answer it with Respond to Interaction",
        text: "When {action-id} is used",
        inputs: { "action-id": { type: "text", name: "Action ID", optional: true } },
        filters: { "action-id": "action-id" },
        values: {
            "action-id": { type: "text", name: "Action ID" },
            interaction,
            user,
            channel: { ...channel, description: "None for a button in a modal", optional: true },
            message: { ...message, description: "None for a button in a modal", optional: true },
        },
    },
    {
        id: "modal-submitted",
        name: "When a Modal Is Submitted",
        category: "Modals",
        icon: "dynamic_form",
        description: "Answer to Field 1 is the first text field's answer, and so on",
        text: "When modal {callback-id} is submitted",
        inputs: callbackFilter,
        filters: { "callback-id": "callback-id" },
        values: {
            "callback-id": { type: "text", name: "Callback ID" },
            interaction,
            user,
            ...Object.fromEntries(
                Array.from({ length: SLACK_MODAL_FIELDS }, (_, i) => [`field-${i + 1}`, { type: "text", name: `Answer to Field ${i + 1}`, description: "None when the modal has fewer fields or it was left empty", optional: true }]),
            ),
        },
    },
    {
        id: "shortcut-used",
        name: "When a Shortcut Is Used",
        category: "Slash Commands",
        icon: "bolt",
        description: "A global shortcut, from Slack's shortcut menu. Add it with its Callback ID in the app's Interactivity settings",
        text: "When shortcut {callback-id} is used",
        inputs: callbackFilter,
        filters: { "callback-id": "callback-id" },
        values: { "callback-id": { type: "text", name: "Callback ID" }, interaction, user },
    },
    {
        id: "message-shortcut-used",
        name: "When a Message Shortcut Is Used",
        category: "Slash Commands",
        icon: "more_vert",
        description: "A shortcut from a message's menu. Add it with its Callback ID in the app's Interactivity settings",
        text: "When message shortcut {callback-id} is used",
        inputs: callbackFilter,
        filters: { "callback-id": "callback-id" },
        values: { "callback-id": { type: "text", name: "Callback ID" }, interaction, user, message, channel },
    },
    {
        id: "bot-added",
        name: "When the Bot Is Added to a Channel",
        category: "Bot",
        icon: "group_add",
        values: { channel, by: { type: "slack-user", name: "Added By", description: "None when it joined by itself", optional: true } },
    },
    { id: "bot-removed", name: "When the Bot Is Removed From a Channel", category: "Bot", icon: "group_remove", description: "It left, or was removed", values: { channel } },
    { id: "bot-ready", name: "When the Bot Is Ready", category: "Bot", icon: "verified", description: "Each time the bot logs in to Slack", values: { bot: { type: "slack-user", name: "Bot User" } } },
    { id: "connection-failed", name: "When the Connection Fails", category: "Bot", icon: "error", values: { error: { type: "text", name: "Connection Error" } } },
];

/** The event a saved command starts: whatever was typed after it is its arguments. */
export function commandEvent(command: SlashCommandDefinition): BlockEventDefinition {
    return {
        id: commandEventId(command),
        name: `When /${command.name} Is Used`,
        category: "Slash Commands",
        icon: "terminal",
        description: "Once the command is added in the Slack app's settings. Arguments is the text typed after it. Answer it with Respond to Interaction",
        values: {
            interaction,
            user,
            channel,
            arguments: { type: "text", name: "Command Arguments", description: "Empty when nothing followed the command" },
        },
    };
}

/** A trigger the session emitted, as the bot's Blocks event. */
export function blockEvent(trigger: string, output: unknown, commands: SlashCommandDefinition[]): FiredEvent {
    const payload = (output ?? {}) as Record<string, unknown>;
    if (trigger === "on-connection-error") return { event: "connection-failed", payload: { error: String(payload.error ?? "") } };
    if (trigger === "on-bot-ready") return { event: "bot-ready", payload };
    if (staticEvents.some((e) => e.id === trigger) || commands.some((c) => commandEventId(c) === trigger)) return { event: trigger, payload };
    throw new Error(`The trigger ${trigger} has no Blocks event`);
}

export function eventName(id: string, commands: SlashCommandDefinition[]): string {
    return [...staticEvents, ...commands.map(commandEvent)].find((e) => e.id === id)?.name ?? id;
}
