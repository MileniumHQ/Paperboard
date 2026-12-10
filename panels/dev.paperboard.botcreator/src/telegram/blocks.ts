// One Telegram bot's commands and values, bound to its live session, and
// the builders (buttons) only its flows use. Each block is one Bot API call;
// this file says what it takes and gives.
import type { Api } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";
import type { BlockCommandDefinition, BlockInputDefinition, BlockSet, BlockValueDefinition, BlocksProjectHandle } from "@mileniumhq/paperapi";
import { errorMessage } from "@mileniumhq/paperapi";
import type { CommandActivity, CommandUses } from "../commandActivity";
import type { BotStatus } from "../blocks/bots";
import { choice } from "../blocks/builders";
import { commandEventId } from "../blocks/events";
import type { SlashCommandDefinition } from "../types";
import { telegramCall } from "./api";
import { chatId, messageRef, ref, userId, type TelegramMessageRef } from "./blockTypes";
import { staticEvents } from "./events";

/** What a Telegram bot's blocks run against. */
export interface TelegramBlocksHost {
    /** the live Bot API client, or why there is none */
    api(): Api;
    /** the bot's @username, without the @ */
    username(): string;
    status(): BotStatus;
    /** how long it has been online; 0 while it isn't */
    uptime(): number;
    commands(): SlashCommandDefinition[];
    activity(): CommandActivity;
    commandUses(command: SlashCommandDefinition): CommandUses | undefined;
    answerPress(id: string, text: string | undefined, alert: boolean): Promise<void>;
    rememberPoll(pollId: string, poll: TelegramMessageRef, answers: string[]): void;
}

type Inputs = Record<string, any>;

/** A button or a row of them, as Button and Button Row build it. */
type TelegramButton = { kind: "button"; button: InlineKeyboardButton } | { kind: "row"; buttons: InlineKeyboardButton[] };

const TEXT_MAX = 4096;
const CAPTION_MAX = 1024;
// a start link's payload, as Telegram takes it
const START_PAYLOAD = /^[A-Za-z0-9_-]{1,64}$/;
const DICE = ["🎲", "🎯", "🏀", "⚽", "🎳", "🎰"] as const;
// what an admin the bot promotes may do: run the chat day to day, but not
// change its info or make admins of their own
const ADMIN_RIGHTS = {
    can_manage_chat: true,
    can_delete_messages: true,
    can_restrict_members: true,
    can_invite_users: true,
    can_pin_messages: true,
    can_manage_topics: true,
    can_manage_video_chats: true,
} as const;
const ALL_PERMISSIONS = {
    can_send_messages: true,
    can_send_audios: true,
    can_send_documents: true,
    can_send_photos: true,
    can_send_videos: true,
    can_send_video_notes: true,
    can_send_voice_notes: true,
    can_send_polls: true,
    can_send_other_messages: true,
    can_add_web_page_previews: true,
    can_change_info: true,
    can_invite_users: true,
    can_pin_messages: true,
    can_manage_topics: true,
};
const NO_PERMISSIONS = Object.fromEntries(Object.keys(ALL_PERMISSIONS).map((key) => [key, false]));

const chat = { type: "telegram-chat", name: "Chat" } as const;
const user = { type: "telegram-user", name: "User" } as const;
const message = { type: "telegram-message", name: "Message" } as const;
const text = { type: "text", name: "Text", maxLength: TEXT_MAX } as const;
const format: BlockInputDefinition = {
    type: "text",
    name: "Format",
    choices: [choice("as plain text", "plain"), choice("as Markdown", "Markdown"), choice("as HTML", "HTML")],
};
const buttons = { type: "list<telegram-button>", name: "Buttons", optional: true } as const;
// Telegram tells a bot who answered only a poll that isn't anonymous
const anonymous: BlockInputDefinition = { type: "boolean", name: "Anonymous", choices: [choice("anonymous", true), choice("showing who answered", false)] };
const topic = { type: "number", name: "Topic", description: "A forum topic's ID; none for the chat itself", optional: true, integer: true, min: 0 } as const;

function parseMode(value: unknown): { parse_mode?: "Markdown" | "HTML" } {
    if (value === "Markdown" || value === "HTML") return { parse_mode: value };
    if (value === undefined || value === "plain") return {};
    throw new Error(`"${String(value)}" isn't a format: plain, Markdown or HTML`);
}

/** Buttons under a message: a Button Row is one row, any other button a row of its own. */
export function inlineKeyboard(items: unknown): { reply_markup?: InlineKeyboardMarkup } {
    if (items === undefined || items === null) return {};
    if (!Array.isArray(items)) throw new Error("Buttons must be a list");
    const rows = (items as TelegramButton[]).map((item) => {
        if (item?.kind === "row" && Array.isArray(item.buttons)) return item.buttons;
        if (item?.kind === "button" && item.button) return [item.button];
        throw new Error("Buttons only takes Telegram's Button and Button Row");
    });
    if (rows.flat().length > 100) throw new Error("A message has at most 100 buttons");
    return rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
}

function buildButton(label: unknown, buttonId: unknown, url: unknown): InlineKeyboardButton {
    const shown = typeof label === "string" ? label.trim() : "";
    if (!shown) throw new Error("A button needs a label");
    const id = typeof buttonId === "string" ? buttonId : "";
    const link = typeof url === "string" ? url.trim() : "";
    if (id && link) throw new Error(`The button "${shown}" has a Button ID and a link. A button does one: starts a flow, or opens a link`);
    if (link) {
        if (!/^(https?|tg):\/\//i.test(link)) throw new Error(`"${link}" isn't a link a Telegram button can open: it starts with https://, http:// or tg://`);
        return { text: shown, url: link };
    }
    if (!id) throw new Error(`The button "${shown}" needs a Button ID, or a link`);
    if (new TextEncoder().encode(id).length > 64) throw new Error(`The Button ID "${id}" is longer than Telegram's 64 bytes`);
    return { text: shown, callback_data: id };
}

const optionalText = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);
const inTopic = (value: unknown) => (typeof value === "number" && value > 0 ? { message_thread_id: value } : {});

/** The commands, values and events of one Telegram bot, bound to it. */
export function telegramBlocks(bot: TelegramBlocksHost): BlockSet {
    const api = () => bot.api();
    const call = <T>(run: (api: Api) => Promise<T>) => telegramCall(() => run(api()));
    const commands: BlockCommandDefinition<Inputs>[] = [
        // messages
        {
            id: "send-message",
            name: "Send Message",
            category: "Messages",
            icon: "send",
            text: "Send {text} to {chat} {format} with {buttons} in topic {topic}",
            inputs: { text, chat, format, buttons, topic },
            output: "telegram-message",
            run: async (i) => ref(await call((a) => a.sendMessage(chatId(i.chat), i.text, { ...parseMode(i.format), ...inlineKeyboard(i.buttons), ...inTopic(i.topic) }))),
        },
        {
            id: "reply-to-message",
            name: "Reply to Message",
            category: "Messages",
            icon: "reply",
            text: "Reply to {message} with {text} {format} and {buttons}",
            inputs: { message, text, format, buttons },
            output: "telegram-message",
            run: async (i) => {
                const at = messageRef(i.message);
                return ref(await call((a) => a.sendMessage(at.chat, i.text, { reply_parameters: { message_id: at.id }, ...parseMode(i.format), ...inlineKeyboard(i.buttons) })));
            },
        },
        {
            id: "edit-message",
            name: "Edit Message",
            category: "Messages",
            icon: "edit",
            description: "Edits a message the bot sent. Without buttons, its buttons go",
            text: "Edit {message} to say {text} {format} with {buttons}",
            inputs: { message, text, format, buttons },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((a) => a.editMessageText(at.chat, at.id, i.text, { ...parseMode(i.format), ...inlineKeyboard(i.buttons) }));
            },
        },
        {
            id: "delete-message",
            name: "Delete Message",
            category: "Messages",
            icon: "delete",
            description: "The bot's own messages, or anyone's where it's an admin. Telegram only deletes messages under two days old",
            text: "Delete {message}",
            inputs: { message },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((a) => a.deleteMessage(at.chat, at.id));
            },
        },
        {
            id: "forward-message",
            name: "Forward Message",
            category: "Messages",
            icon: "forward",
            text: "Forward {message} to {chat}",
            inputs: { message, chat },
            output: "telegram-message",
            run: async (i) => {
                const at = messageRef(i.message);
                return ref(await call((a) => a.forwardMessage(chatId(i.chat), at.chat, at.id)));
            },
        },
        {
            id: "pin-message",
            name: "Pin Message",
            category: "Messages",
            icon: "push_pin",
            description: "In a group the bot must be an admin that can pin",
            text: "Pin {message}, {notify}",
            inputs: { message, notify: { type: "boolean", name: "Notify", choices: [choice("telling everyone", true), choice("quietly", false)] } },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((a) => a.pinChatMessage(at.chat, at.id, { disable_notification: !i.notify }));
            },
        },
        {
            id: "unpin-message",
            name: "Unpin Message",
            category: "Messages",
            icon: "keep_off",
            text: "Unpin {message}",
            inputs: { message },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((a) => a.unpinChatMessage(at.chat, at.id));
            },
        },
        {
            id: "send-photo",
            name: "Send Photo",
            category: "Messages",
            icon: "image",
            description: "Telegram downloads the photo from its web address itself: at most 5 MB, on the public internet",
            text: "Send the photo at {url} to {chat} with caption {caption}",
            inputs: { url: { type: "url", name: "Link" }, chat, caption: { type: "text", name: "Caption", optional: true, maxLength: CAPTION_MAX } },
            output: "telegram-message",
            run: async (i) => ref(await call((a) => a.sendPhoto(chatId(i.chat), i.url, { ...(optionalText(i.caption) ? { caption: i.caption } : {}) }))),
        },
        {
            id: "send-file",
            name: "Send File",
            category: "Messages",
            icon: "attach_file",
            description: "Telegram downloads the file from its web address itself: at most 20 MB, on the public internet",
            text: "Send the file at {url} to {chat} with caption {caption}",
            inputs: { url: { type: "url", name: "Link" }, chat, caption: { type: "text", name: "Caption", optional: true, maxLength: CAPTION_MAX } },
            output: "telegram-message",
            run: async (i) => ref(await call((a) => a.sendDocument(chatId(i.chat), i.url, { ...(optionalText(i.caption) ? { caption: i.caption } : {}) }))),
        },
        {
            id: "send-location",
            name: "Send Location",
            category: "Messages",
            icon: "location_on",
            text: "Send the location {latitude}, {longitude} to {chat}",
            inputs: {
                latitude: { type: "number", name: "Latitude", min: -90, max: 90 },
                longitude: { type: "number", name: "Longitude", min: -180, max: 180 },
                chat,
            },
            output: "telegram-message",
            run: async (i) => ref(await call((a) => a.sendLocation(chatId(i.chat), i.latitude, i.longitude))),
        },
        {
            id: "send-dice",
            name: "Roll Dice",
            category: "Messages",
            icon: "casino",
            description: "Telegram rolls it, animated, and gives what it landed on: 1 to 6, or 1 to 64 for the slot machine",
            text: "Roll {emoji} in {chat}",
            inputs: { emoji: { type: "text", name: "Dice", choices: DICE.map((d) => choice(d, d)) }, chat },
            output: "number",
            outputName: "Result",
            run: async (i) => (await call((a) => a.sendDice(chatId(i.chat), i.emoji))).dice.value,
        },
        {
            id: "show-typing",
            name: "Show Typing",
            category: "Messages",
            icon: "more_horiz",
            description: "For about five seconds, or until the bot sends a message",
            text: "Show typing in {chat}",
            inputs: { chat },
            run: async (i) => {
                await call((a) => a.sendChatAction(chatId(i.chat), "typing"));
            },
        },
        {
            id: "send-poll",
            name: "Send Poll",
            category: "Messages",
            icon: "ballot",
            text: "Send poll {question} to {chat} with {answers}, {anonymous}, {multiple}",
            inputs: {
                question: { type: "text", name: "Question", maxLength: 300 },
                chat,
                answers: { type: "list<text>", name: "Answers", description: "2 to 10" },
                anonymous,
                multiple: { type: "boolean", name: "Answers Each", choices: [choice("one answer each", false), choice("several answers each", true)] },
            },
            output: "telegram-message",
            run: async (i) => {
                const answers = pollAnswers(i.answers);
                const sent = await call((a) => a.sendPoll(chatId(i.chat), i.question, answers, { is_anonymous: i.anonymous, allows_multiple_answers: i.multiple }));
                bot.rememberPoll(sent.poll.id, ref(sent), answers);
                return ref(sent);
            },
        },
        {
            id: "send-quiz",
            name: "Send Quiz",
            category: "Messages",
            icon: "quiz",
            description: "A poll with one right answer, counted from 1. The explanation shows to whoever picks a wrong one",
            text: "Send quiz {question} to {chat} with {answers}, the right one {correct}, explaining {explanation}, {anonymous}",
            inputs: {
                question: { type: "text", name: "Question", maxLength: 300 },
                chat,
                answers: { type: "list<text>", name: "Answers", description: "2 to 10" },
                correct: { type: "number", name: "Right Answer", integer: true, min: 1, max: 10 },
                explanation: { type: "text", name: "Explanation", optional: true, maxLength: 200 },
                anonymous,
            },
            output: "telegram-message",
            run: async (i) => {
                const answers = pollAnswers(i.answers);
                if (i.correct > answers.length) throw new Error(`The right answer is ${i.correct}, but the quiz has ${answers.length} answers`);
                const sent = await call((a) =>
                    a.sendPoll(chatId(i.chat), i.question, answers, { type: "quiz", is_anonymous: i.anonymous, correct_option_ids: [i.correct - 1], ...(optionalText(i.explanation) ? { explanation: i.explanation } : {}) }),
                );
                bot.rememberPoll(sent.poll.id, ref(sent), answers);
                return ref(sent);
            },
        },
        // reactions
        {
            id: "add-reaction",
            name: "React to Message",
            category: "Reactions",
            icon: "add_reaction",
            description: "One of the emoji Telegram allows as a reaction. It replaces the bot's earlier reaction",
            text: "React to {message} with {emoji}",
            inputs: { message, emoji: { type: "text", name: "Emoji" } },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((a) => a.setMessageReaction(at.chat, at.id, [{ type: "emoji", emoji: i.emoji }])).catch((err: unknown) => {
                    throw new Error(/^Reaction invalid$/.test(errorMessage(err)) ? `${i.emoji} isn't one of the reactions Telegram allows, or this chat turned it off` : errorMessage(err));
                });
            },
        },
        // buttons and keyboards
        {
            id: "answer-button-press",
            name: "Answer Button Press",
            category: "Buttons & Menus",
            icon: "reply",
            description: "Shows a short note, or an alert they close, to whoever pressed. A press no flow answers in 2.5 seconds is answered for it",
            text: "Answer {press} with {text}, {alert}",
            inputs: {
                press: { type: "telegram-press", name: "Press" },
                text: { type: "text", name: "Text", optional: true, maxLength: 200 },
                alert: { type: "boolean", name: "Shown As", choices: [choice("as a note", false), choice("as an alert", true)] },
            },
            run: (i) => bot.answerPress(String(i.press), optionalText(i.text), i.alert),
        },
        {
            id: "ask-for-reply",
            name: "Ask for a Reply",
            category: "Buttons & Menus",
            icon: "quickreply",
            description: "Opens a reply to this message on their keyboard; their answer arrives as a message replying to it",
            text: "Ask {text} in {chat}, hinting {hint}",
            inputs: { text, chat, hint: { type: "text", name: "Hint", optional: true, maxLength: 64 } },
            output: "telegram-message",
            run: async (i) =>
                ref(await call((a) => a.sendMessage(chatId(i.chat), i.text, { reply_markup: { force_reply: true, ...(optionalText(i.hint) ? { input_field_placeholder: i.hint } : {}) } }))),
        },
        {
            id: "show-reply-keyboard",
            name: "Show Reply Keyboard",
            category: "Buttons & Menus",
            icon: "keyboard",
            description: "Buttons in place of their keyboard, one per row; pressing one sends its text as a message",
            text: "Send {text} to {chat} with keyboard {keys}, {one-time}",
            inputs: {
                text,
                chat,
                keys: { type: "list<text>", name: "Keys" },
                "one-time": { type: "boolean", name: "Hides", choices: [choice("hidden once used", true), choice("kept until hidden", false)] },
            },
            output: "telegram-message",
            run: async (i) => {
                const keys = (Array.isArray(i.keys) ? i.keys : []).map(String).filter((k: string) => k.trim());
                if (!keys.length) throw new Error("A reply keyboard needs at least one key");
                return ref(await call((a) => a.sendMessage(chatId(i.chat), i.text, { reply_markup: { keyboard: keys.map((k: string) => [{ text: k }]), one_time_keyboard: i["one-time"], resize_keyboard: true } })));
            },
        },
        {
            id: "hide-reply-keyboard",
            name: "Hide Reply Keyboard",
            category: "Buttons & Menus",
            icon: "keyboard_hide",
            description: "Telegram hides it with a message",
            text: "Send {text} to {chat} and hide the keyboard",
            inputs: { text, chat },
            output: "telegram-message",
            run: async (i) => ref(await call((a) => a.sendMessage(chatId(i.chat), i.text, { reply_markup: { remove_keyboard: true } }))),
        },
        // members
        {
            id: "ban-user",
            name: "Ban User",
            category: "Members",
            icon: "block",
            description: "They leave the group and can't come back until they're unbanned. The bot must be an admin",
            text: "Ban {user} from {chat}",
            inputs: { user, chat },
            run: async (i) => {
                await call((a) => a.banChatMember(chatId(i.chat), userId(i.user)));
            },
        },
        {
            id: "unban-user",
            name: "Unban User",
            category: "Members",
            icon: "lock_open",
            description: "They can join again by a link; they aren't added back",
            text: "Unban {user} in {chat}",
            inputs: { user, chat },
            run: async (i) => {
                await call((a) => a.unbanChatMember(chatId(i.chat), userId(i.user), { only_if_banned: true }));
            },
        },
        {
            id: "restrict-user",
            name: "Mute User",
            category: "Members",
            icon: "timer",
            description: "They can read but not send anything, for at most a year (525600 minutes). Only in supergroups",
            text: "Mute {user} in {chat} for {minutes} minutes",
            inputs: { user, chat, minutes: { type: "number", name: "Minutes", integer: true, min: 1, max: 525_600 } },
            run: async (i) => {
                const until = Math.floor(Date.now() / 1000) + i.minutes * 60;
                await call((a) => a.restrictChatMember(chatId(i.chat), userId(i.user), NO_PERMISSIONS, { until_date: until }));
            },
        },
        {
            id: "unrestrict-user",
            name: "Let User Talk Again",
            category: "Members",
            icon: "timer_off",
            description: "Lifts every restriction on them; the group's own rules still apply",
            text: "Let {user} talk again in {chat}",
            inputs: { user, chat },
            run: async (i) => {
                await call((a) => a.restrictChatMember(chatId(i.chat), userId(i.user), ALL_PERMISSIONS));
            },
        },
        {
            id: "promote-user",
            name: "Make Admin",
            category: "Members",
            icon: "shield_person",
            description: "They can manage the chat, delete messages, restrict members, invite, pin and manage topics, but not change the chat's info or make admins. A title shows only in supergroups",
            text: "Make {user} an admin of {chat} titled {title}",
            inputs: { user, chat, title: { type: "text", name: "Title", optional: true, maxLength: 16 } },
            run: async (i) => {
                const where = chatId(i.chat);
                const who = userId(i.user);
                await call((a) => a.promoteChatMember(where, who, ADMIN_RIGHTS));
                if (optionalText(i.title)) await call((a) => a.setChatAdministratorCustomTitle(where, who, i.title));
            },
        },
        {
            id: "approve-join-request",
            name: "Approve Join Request",
            category: "Members",
            icon: "how_to_reg",
            text: "Let {user} join {chat}",
            inputs: { user, chat },
            run: async (i) => {
                await call((a) => a.approveChatJoinRequest(chatId(i.chat), userId(i.user)));
            },
        },
        {
            id: "decline-join-request",
            name: "Decline Join Request",
            category: "Members",
            icon: "person_off",
            text: "Turn down {user} joining {chat}",
            inputs: { user, chat },
            run: async (i) => {
                await call((a) => a.declineChatJoinRequest(chatId(i.chat), userId(i.user)));
            },
        },
        // chats
        {
            id: "set-chat-title",
            name: "Rename Chat",
            category: "Chats",
            icon: "edit",
            text: "Rename {chat} to {title}",
            inputs: { chat, title: { type: "text", name: "Title", maxLength: 128 } },
            run: async (i) => {
                await call((a) => a.setChatTitle(chatId(i.chat), i.title));
            },
        },
        {
            id: "set-chat-description",
            name: "Set Chat Description",
            category: "Chats",
            icon: "subject",
            description: "An empty description clears it",
            text: "Set the description of {chat} to {description}",
            inputs: { chat, description: { type: "text", name: "Description", optional: true, maxLength: 255 } },
            run: async (i) => {
                await call((a) => a.setChatDescription(chatId(i.chat), i.description ?? ""));
            },
        },
        {
            id: "create-invite-link",
            name: "Create Invite Link",
            category: "Chats",
            icon: "link",
            description: "A limit of 0 is no limit, and 0 hours never expires. The bot must be an admin that can invite",
            text: "Create invite link {name} to {chat} for {limit} people, expiring in {hours} hours",
            inputs: {
                name: { type: "text", name: "Name", optional: true, maxLength: 32 },
                chat,
                limit: { type: "number", name: "Limit", integer: true, min: 0, max: 99_999 },
                hours: { type: "number", name: "Hours", integer: true, min: 0, max: 8_760 },
            },
            output: "url",
            outputName: "Invite Link",
            run: async (i) =>
                (
                    await call((a) =>
                        a.createChatInviteLink(chatId(i.chat), {
                            ...(optionalText(i.name) ? { name: i.name } : {}),
                            ...(i.limit ? { member_limit: i.limit } : {}),
                            ...(i.hours ? { expire_date: Math.floor(Date.now() / 1000) + i.hours * 3600 } : {}),
                        }),
                    )
                ).invite_link,
        },
        {
            id: "leave-chat",
            name: "Leave Chat",
            category: "Chats",
            icon: "logout",
            text: "Leave {chat}",
            dangerous: true,
            inputs: { chat },
            run: async (i) => {
                await call((a) => a.leaveChat(chatId(i.chat)));
            },
        },
        {
            id: "create-topic",
            name: "Create Topic",
            category: "Chats",
            icon: "add_comment",
            description: "In a forum supergroup, where the bot is an admin that can manage topics. Gives the topic's ID",
            text: "Create topic {name} in {chat}",
            inputs: { name: { type: "text", name: "Name", maxLength: 128 }, chat },
            output: "number",
            outputName: "Topic",
            run: async (i) => (await call((a) => a.createForumTopic(chatId(i.chat), i.name))).message_thread_id,
        },
        {
            id: "close-topic",
            name: "Close Topic",
            category: "Chats",
            icon: "lock",
            text: "Close topic {topic} in {chat}",
            inputs: { topic: { type: "number", name: "Topic", integer: true, min: 1 }, chat },
            run: async (i) => {
                await call((a) => a.closeForumTopic(chatId(i.chat), i.topic));
            },
        },
        {
            id: "rename-topic",
            name: "Rename Topic",
            category: "Chats",
            icon: "edit",
            text: "Rename topic {topic} in {chat} to {name}",
            inputs: { topic: { type: "number", name: "Topic", integer: true, min: 1 }, chat, name: { type: "text", name: "Name", maxLength: 128 } },
            run: async (i) => {
                await call((a) => a.editForumTopic(chatId(i.chat), i.topic, { name: i.name }));
            },
        },
    ];

    // by its event's id: like the event, it names the same command after it's made again
    const commandInput = {
        type: "text",
        name: "Command",
        choices: () => bot.commands().map((command) => choice(`/${command.name}`, commandEventId(command))),
    } as const;
    const commandOf = (value: unknown): SlashCommandDefinition => {
        const found = bot.commands().find((command) => commandEventId(command) === value);
        if (!found) throw new Error("The bot has no such command any more. Pick one again");
        return found;
    };
    const values: BlockValueDefinition<Inputs>[] = [
        { id: "username", name: "Bot Username", category: "Bot", icon: "alternate_email", description: "Without the @", type: "text", read: () => bot.username() },
        {
            id: "start-link",
            name: "Start Link",
            category: "Bot",
            icon: "link",
            description: "Opens a chat with the bot and starts it with the payload: When Someone Starts the Bot gets it. 1 to 64 letters, digits, _ and -",
            text: "Start link with payload {payload}",
            inputs: { payload: { type: "text", name: "Payload", maxLength: 64 } },
            type: "url",
            read: (i) => {
                const payload = String(i.payload ?? "");
                if (!START_PAYLOAD.test(payload)) throw new Error(`"${payload}" can't be a start link's payload: 1 to 64 letters, digits, _ and -`);
                return `https://t.me/${bot.username()}?start=${payload}`;
            },
        },
        {
            id: "add-to-group-link",
            name: "Add to Group Link",
            category: "Bot",
            icon: "group_add",
            description: "Opens Telegram's group picker to add the bot",
            type: "url",
            read: () => `https://t.me/${bot.username()}?startgroup=true`,
        },
        {
            id: "chat-member-count",
            name: "Chat Member Count",
            category: "Chats",
            icon: "group",
            text: "Members of {chat}",
            inputs: { chat },
            type: "number",
            read: (i) => call((a) => a.getChatMemberCount(chatId(i.chat))),
        },
        { id: "status", name: "Status", category: "Bot", icon: "radio_button_checked", description: "online, connecting, offline or turned off", type: "text", changes: true, read: () => bot.status() },
        { id: "uptime", name: "Uptime", category: "Bot", icon: "timer", description: "How long the bot has been online; 0 while it's offline", type: "duration", read: () => bot.uptime() },
        {
            id: "commands-last-day",
            name: "Commands Used Today",
            category: "Slash Commands",
            icon: "bar_chart",
            description: "Commands used in the last 24 hours. Counted since Bot Creator started, so it starts again from 0 after a restart",
            type: "number",
            read: () => bot.activity().total,
        },
        {
            id: "command-uses",
            name: "Times a Command Was Used",
            category: "Slash Commands",
            icon: "tag",
            description: "Counted since Bot Creator started",
            text: "Times {command} was used",
            inputs: { command: commandInput },
            type: "number",
            read: (i) => bot.commandUses(commandOf(i.command))?.count ?? 0,
        },
        {
            id: "command-last-used",
            name: "When a Command Was Last Used",
            category: "Slash Commands",
            icon: "history",
            description: "Since Bot Creator started",
            text: "When {command} was last used",
            inputs: { command: commandInput },
            type: "timestamp",
            read: (i) => {
                const command = commandOf(i.command);
                const uses = bot.commandUses(command);
                if (!uses) throw new Error(`/${command.name} hasn't been used since Bot Creator started`);
                return uses.last;
            },
        },
        // builders: they never reach Telegram until a message carries them
        {
            id: "create-button",
            name: "Button",
            category: "Buttons & Menus",
            icon: "smart_button",
            description: "A button under a message. A press starts When a Button Is Pressed with its Button ID; a link button opens its link instead",
            text: "Button {label} with ID {button-id} or link {url}",
            inputs: {
                label: { type: "text", name: "Label", maxLength: 64 },
                "button-id": { type: "text", name: "Button ID", optional: true, maxLength: 64 },
                url: { type: "url", name: "Link", optional: true },
            },
            type: "telegram-button",
            read: (i): TelegramButton => ({ kind: "button", button: buildButton(i.label, i["button-id"], i.url) }),
        },
        {
            id: "create-button-row",
            name: "Button Row",
            category: "Buttons & Menus",
            icon: "view_week",
            description: "Buttons side by side on one row. Any other button goes on a row of its own",
            text: "Row of {buttons}",
            inputs: { buttons: { type: "list<telegram-button>", name: "Buttons" } },
            type: "telegram-button",
            read: (i): TelegramButton => {
                const items = (Array.isArray(i.buttons) ? i.buttons : []) as TelegramButton[];
                if (!items.length) throw new Error("A button row needs at least one button");
                if (items.some((item) => item?.kind !== "button")) throw new Error("A button row holds buttons, not other rows");
                if (items.length > 8) throw new Error("A row has at most 8 buttons");
                return { kind: "row", buttons: items.map((item) => (item as { button: InlineKeyboardButton }).button) };
            },
        },
    ];
    return { commands, values, events: staticEvents };
}

function pollAnswers(raw: unknown): string[] {
    const answers = (Array.isArray(raw) ? raw : []).map((a) => String(a).trim()).filter(Boolean);
    if (answers.length < 2 || answers.length > 10) throw new Error(`A poll has 2 to 10 answers, not ${answers.length}`);
    return answers;
}

/** Tells Blocks when the bot's status changed, each time the session says something did: call the result then. */
export function telegramValueChanges(blocks: BlocksProjectHandle, bot: TelegramBlocksHost, noteProblem: (text: string) => void): () => void {
    let last = bot.status();
    return () => {
        const next = bot.status();
        if (next === last) return;
        last = next;
        blocks.changed("status").catch((err) => noteProblem(`The change to status did not reach Blocks: ${errorMessage(err)}`));
    };
}
