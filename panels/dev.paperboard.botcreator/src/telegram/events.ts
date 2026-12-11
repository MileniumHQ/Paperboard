// The events a Telegram bot's project fires. The session fires each by its
// id with its payload already in the event's shape; a command fires the
// event its id names (commandEventId, the same on every platform).
import { t } from "../lang";
import type { BlockEventDefinition } from "@mileniumhq/paperapi";
import { commandEventId } from "../blocks/events";
import type { FiredEvent } from "../session";
import type { SlashCommandDefinition } from "../types";

const chat = () => ({ type: "telegram-chat", name: t("names.chat") } as const);
const user = () => ({ type: "telegram-user", name: t("names.user") } as const);
const message = () => ({ type: "telegram-message", name: t("names.message") } as const);
const chatFilter = { chat: { ...chat(), optional: true } } as const;
const messageValues = () => ({
    message: message(),
    text: { type: "text", name: t("names.messageText"), description: t("telegram.shared.messageValues.text.description"), optional: true },
    author: { type: "telegram-user", name: t("names.messageAuthor") },
    chat: chat(),
    "replying-to": { type: "telegram-message", name: t("telegram.shared.messageValues.replyingTo.name"), description: t("telegram.shared.messageValues.replyingTo.description"), optional: true },
    topic: { type: "number", name: t("telegram.shared.messageValues.topic.name"), description: t("telegram.shared.messageValues.topic.description"), optional: true },
} as const);
const reactionValues = () => ({
    emoji: { type: "text", name: t("names.reactionEmoji") },
    user: user(),
    message: message(),
    chat: chat(),
} as const);
const memberValues = { user: user(), chat: chat() } as const;

export const staticEvents = (): BlockEventDefinition[] => ([
    { id: "message-received", name: t("telegram.messages.messageReceived.name"), category: t("categories.messages"), icon: "chat", text: t("telegram.messages.messageReceived.text"), inputs: chatFilter, filters: { chat: "chat" }, values: messageValues() },
    { id: "message-edited", name: t("telegram.messages.messageEdited.name"), category: t("categories.messages"), icon: "edit_note", text: t("telegram.messages.messageEdited.text"), inputs: chatFilter, filters: { chat: "chat" }, values: messageValues() },
    {
        id: "bot-started",
        name: t("telegram.bot.botStarted.name"),
        category: t("categories.bot"),
        icon: "play_circle",
        description: t("telegram.bot.botStarted.description"),
        values: {
            user: user(),
            chat: chat(),
            payload: { type: "text", name: t("telegram.bot.botStarted.values.payload.name"), description: t("telegram.bot.botStarted.values.payload.description"), optional: true },
        },
    },
    {
        id: "button-pressed",
        name: t("telegram.buttonsMenus.buttonPressed.name"),
        category: t("categories.buttonsMenus"),
        icon: "touch_app",
        description: t("telegram.buttonsMenus.buttonPressed.description"),
        text: t("telegram.buttonsMenus.buttonPressed.text"),
        inputs: { "button-id": { type: "text", name: t("names.buttonID"), optional: true } },
        filters: { "button-id": "button-id" },
        values: {
            "button-id": { type: "text", name: t("names.buttonID") },
            press: { type: "telegram-press", name: t("telegram.buttonsMenus.buttonPressed.values.press.name") },
            user: user(),
            chat: { ...chat(), description: t("telegram.shared.noneOnInlineMessage"), optional: true },
            message: { ...message(), description: t("telegram.shared.noneOnInlineMessage"), optional: true },
        },
    },
    {
        id: "poll-answered",
        name: t("telegram.messages.pollAnswered.name"),
        category: t("categories.messages"),
        icon: "how_to_vote",
        description: t("telegram.messages.pollAnswered.description"),
        values: {
            user: user(),
            poll: { type: "telegram-message", name: t("names.poll"), description: t("telegram.messages.pollAnswered.values.poll.description"), optional: true },
            choices: { type: "list<number>", name: t("telegram.messages.pollAnswered.values.choices.name") },
            answers: { type: "list<text>", name: t("telegram.messages.pollAnswered.values.answers.name"), description: t("telegram.messages.pollAnswered.values.answers.description") },
        },
    },
    {
        id: "member-joined",
        name: t("telegram.members.memberJoined.name"),
        category: t("categories.members"),
        icon: "person_add",
        text: t("telegram.members.memberJoined.text"),
        inputs: chatFilter,
        filters: { chat: "chat" },
        values: memberValues,
    },
    {
        id: "member-left",
        name: t("telegram.members.memberLeft.name"),
        category: t("categories.members"),
        icon: "person_remove",
        text: t("telegram.members.memberLeft.text"),
        inputs: chatFilter,
        filters: { chat: "chat" },
        values: memberValues,
    },
    {
        id: "join-requested",
        name: t("telegram.members.joinRequested.name"),
        category: t("categories.members"),
        icon: "how_to_reg",
        description: t("telegram.members.joinRequested.description"),
        text: t("telegram.members.joinRequested.text"),
        inputs: chatFilter,
        filters: { chat: "chat" },
        values: { ...memberValues, bio: { type: "text", name: t("telegram.members.joinRequested.values.bio.name"), description: t("descriptions.noneWhenTheyHaveNone"), optional: true } },
    },
    {
        id: "reaction-added",
        name: t("telegram.reactions.reactionAdded.name"),
        category: t("categories.reactions"),
        icon: "add_reaction",
        description: t("descriptions.telegramOnlyTellsABot"),
        text: t("telegram.reactions.reactionAdded.text"),
        inputs: { emoji: { type: "text", name: t("names.emoji"), optional: true } },
        filters: { emoji: "emoji" },
        values: reactionValues(),
    },
    {
        id: "reaction-removed",
        name: t("telegram.reactions.reactionRemoved.name"),
        category: t("categories.reactions"),
        icon: "heart_broken",
        description: t("descriptions.telegramOnlyTellsABot"),
        text: t("telegram.reactions.reactionRemoved.text"),
        inputs: { emoji: { type: "text", name: t("names.emoji"), optional: true } },
        filters: { emoji: "emoji" },
        values: reactionValues(),
    },
    {
        id: "bot-added",
        name: t("telegram.bot.botAdded.name"),
        category: t("categories.bot"),
        icon: "group_add",
        values: { chat: chat(), by: { type: "telegram-user", name: t("names.addedBy") } },
    },
    {
        id: "bot-removed",
        name: t("telegram.bot.botRemoved.name"),
        category: t("categories.bot"),
        icon: "group_remove",
        description: t("telegram.bot.botRemoved.description"),
        values: { chat: chat(), by: { type: "telegram-user", name: t("telegram.bot.botRemoved.values.by.name") } },
    },
    { id: "bot-ready", name: t("telegram.bot.botReady.name"), category: t("categories.bot"), icon: "verified", description: t("telegram.bot.botReady.description"), values: { username: { type: "text", name: t("names.botUsername") } } },
    { id: "connection-failed", name: t("telegram.bot.connectionFailed.name"), category: t("categories.bot"), icon: "error", values: { error: { type: "text", name: t("names.connectionError") } } },
]);

/** The event a saved command starts: whatever was typed after it is its arguments. */
export function commandEvent(command: SlashCommandDefinition): BlockEventDefinition {
    return {
        id: commandEventId(command),
        name: t("telegram.commandEvent.name", { name: command.name }),
        category: t("categories.slashCommands"),
        icon: "terminal",
        description: t("telegram.commandEvent.description"),
        values: {
            user: user(),
            chat: chat(),
            message: message(),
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
