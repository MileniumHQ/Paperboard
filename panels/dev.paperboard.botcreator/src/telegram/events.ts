// The events a Telegram bot's project fires. The session fires each by its
// id with its payload already in the event's shape; a command fires the
// event its id names (commandEventId, the same on every platform).
import type { BlockEventDefinition } from "@mileniumhq/paperapi";
import { commandEventId } from "../blocks/events";
import type { FiredEvent } from "../session";
import type { SlashCommandDefinition } from "../types";

const chat = { type: "telegram-chat", name: "Chat" } as const;
const user = { type: "telegram-user", name: "User" } as const;
const message = { type: "telegram-message", name: "Message" } as const;
const chatFilter = { chat: { ...chat, optional: true } } as const;
const messageValues = {
    message,
    text: { type: "text", name: "Message Text", description: "A photo's or file's caption; none for a message with neither", optional: true },
    author: { type: "telegram-user", name: "Message Author" },
    chat,
    "replying-to": { type: "telegram-message", name: "Replying To", description: "None when it isn't a reply", optional: true },
    topic: { type: "number", name: "Forum Topic", description: "The forum topic it's in; none outside a forum's topics", optional: true },
} as const;
const reactionValues = {
    emoji: { type: "text", name: "Reaction Emoji" },
    user,
    message,
    chat,
} as const;
const memberValues = { user, chat } as const;

export const staticEvents: BlockEventDefinition[] = [
    { id: "message-received", name: "When a Message Is Received", category: "Messages", icon: "chat", text: "When a message is received in {chat}", inputs: chatFilter, filters: { chat: "chat" }, values: messageValues },
    { id: "message-edited", name: "When a Message Is Edited", category: "Messages", icon: "edit_note", text: "When a message is edited in {chat}", inputs: chatFilter, filters: { chat: "chat" }, values: messageValues },
    {
        id: "bot-started",
        name: "When Someone Starts the Bot",
        category: "Bot",
        icon: "play_circle",
        description: "Someone pressed Start, or opened the bot's start link. Payload is what the link carried",
        values: {
            user,
            chat,
            payload: { type: "text", name: "Start Payload", description: "The text after /start; none when there was none", optional: true },
        },
    },
    {
        id: "button-pressed",
        name: "When a Button Is Pressed",
        category: "Buttons & Menus",
        icon: "touch_app",
        description: "A press on a button of a message this bot sent. Answer it with Answer Button Press; one no flow answers is answered for it",
        text: "When {button-id} is pressed",
        inputs: { "button-id": { type: "text", name: "Button ID", optional: true } },
        filters: { "button-id": "button-id" },
        values: {
            "button-id": { type: "text", name: "Button ID" },
            press: { type: "telegram-press", name: "Button Press" },
            user,
            chat: { ...chat, description: "None for a button on an inline message", optional: true },
            message: { ...message, description: "None for a button on an inline message", optional: true },
        },
    },
    {
        id: "poll-answered",
        name: "When a Poll Is Answered",
        category: "Messages",
        icon: "how_to_vote",
        description: "Telegram only tells the bot about polls that aren't anonymous. Chosen numbers count from 1; none when the answer was taken back",
        values: {
            user,
            poll: { type: "telegram-message", name: "Poll", description: "None for a poll the bot didn't send since Bot Creator started", optional: true },
            choices: { type: "list<number>", name: "Chosen Numbers" },
            answers: { type: "list<text>", name: "Chosen Answers", description: "The choices' text; none for a poll the bot didn't send since Bot Creator started" },
        },
    },
    {
        id: "member-joined",
        name: "When a Member Joins",
        category: "Members",
        icon: "person_add",
        text: "When a member joins {chat}",
        inputs: chatFilter,
        filters: { chat: "chat" },
        values: memberValues,
    },
    {
        id: "member-left",
        name: "When a Member Leaves",
        category: "Members",
        icon: "person_remove",
        text: "When a member leaves {chat}",
        inputs: chatFilter,
        filters: { chat: "chat" },
        values: memberValues,
    },
    {
        id: "join-requested",
        name: "When Someone Asks to Join",
        category: "Members",
        icon: "how_to_reg",
        description: "For a chat whose invite link needs approval. Answer with Approve or Decline Join Request; the bot must be an admin",
        text: "When someone asks to join {chat}",
        inputs: chatFilter,
        filters: { chat: "chat" },
        values: { ...memberValues, bio: { type: "text", name: "Bio", description: "None when they have none", optional: true } },
    },
    {
        id: "reaction-added",
        name: "When a Reaction Is Added",
        category: "Reactions",
        icon: "add_reaction",
        description: "Telegram only tells a bot that is an admin of the chat",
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
        description: "Telegram only tells a bot that is an admin of the chat",
        text: "When {emoji} is removed from a message",
        inputs: { emoji: { type: "text", name: "Emoji", optional: true } },
        filters: { emoji: "emoji" },
        values: reactionValues,
    },
    {
        id: "bot-added",
        name: "When the Bot Is Added to a Chat",
        category: "Bot",
        icon: "group_add",
        values: { chat, by: { type: "telegram-user", name: "Added By" } },
    },
    {
        id: "bot-removed",
        name: "When the Bot Is Removed from a Chat",
        category: "Bot",
        icon: "group_remove",
        description: "It left, was removed, or was blocked in a private chat",
        values: { chat, by: { type: "telegram-user", name: "Removed By" } },
    },
    { id: "bot-ready", name: "When the Bot Is Ready", category: "Bot", icon: "verified", description: "Each time the bot logs in to Telegram", values: { username: { type: "text", name: "Bot Username" } } },
    { id: "connection-failed", name: "When the Connection Fails", category: "Bot", icon: "error", values: { error: { type: "text", name: "Connection Error" } } },
];

/** The event a saved command starts: whatever was typed after it is its arguments. */
export function commandEvent(command: SlashCommandDefinition): BlockEventDefinition {
    return {
        id: commandEventId(command),
        name: `When /${command.name} Is Used`,
        category: "Slash Commands",
        icon: "terminal",
        description: "In any chat with the bot. Arguments is the text typed after the command",
        values: {
            user,
            chat,
            message,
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
