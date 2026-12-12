// One Telegram bot's commands and values, bound to its live session, and
// the builders (buttons) only its flows use. Each block is one Bot API call;
// this file says what it takes and gives.
import { t } from "../lang";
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

const chat = () => ({ type: "telegram-chat", name: t("names.chat") } as const);
const user = () => ({ type: "telegram-user", name: t("names.user") } as const);
const message = () => ({ type: "telegram-message", name: t("names.message") } as const);
const text = () => ({ type: "text", name: t("names.text"), maxLength: TEXT_MAX } as const);
const format = (): BlockInputDefinition => ({
    type: "text",
    name: t("telegram.shared.format.name"),
    choices: [choice(t("telegram.shared.format.choices.plain"), "plain"), choice(t("telegram.shared.format.choices.markdown"), "Markdown"), choice(t("telegram.shared.format.choices.html"), "HTML")],
});
const buttons = () => ({ type: "list<telegram-button>", name: t("names.buttons"), optional: true } as const);
// Telegram tells a bot who answered only a poll that isn't anonymous
const anonymous = (): BlockInputDefinition => ({ type: "boolean", name: t("telegram.shared.anonymous.name"), choices: [choice(t("telegram.shared.anonymous.choices.anonymous"), true), choice(t("telegram.shared.anonymous.choices.showingWhoAnswered"), false)] });
const topic = () => ({ type: "number", name: t("names.topic"), description: t("telegram.shared.topic.description"), optional: true, integer: true, min: 0 } as const);

function parseMode(value: unknown): { parse_mode?: "Markdown" | "HTML" } {
    if (value === "Markdown" || value === "HTML") return { parse_mode: value };
    if (value === undefined || value === "plain") return {};
    throw new Error(t("telegram.errors.isntAFormatPlainMarkdown", { value: String(value) }));
}

/** Buttons under a message: a Button Row is one row, any other button a row of its own. */
export function inlineKeyboard(items: unknown): { reply_markup?: InlineKeyboardMarkup } {
    if (items === undefined || items === null) return {};
    if (!Array.isArray(items)) throw new Error(t("slack.errors.buttonsMustBeAList"));
    const rows = (items as TelegramButton[]).map((item) => {
        if (item?.kind === "row" && Array.isArray(item.buttons)) return item.buttons;
        if (item?.kind === "button" && item.button) return [item.button];
        throw new Error(t("telegram.errors.buttonsOnlyTakesTelegramsButton"));
    });
    if (rows.flat().length > 100) throw new Error(t("telegram.errors.aMessageHasAtMost"));
    return rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
}

function buildButton(label: unknown, buttonId: unknown, url: unknown): InlineKeyboardButton {
    const shown = typeof label === "string" ? label.trim() : "";
    if (!shown) throw new Error(t("slack.errors.aButtonNeedsALabel"));
    const id = typeof buttonId === "string" ? buttonId : "";
    const link = typeof url === "string" ? url.trim() : "";
    if (id && link) throw new Error(t("telegram.errors.theButtonHasAButton", { shown }));
    if (link) {
        if (!/^(https?|tg):\/\//i.test(link)) throw new Error(t("telegram.errors.isntALinkATelegram", { link }));
        return { text: shown, url: link };
    }
    if (!id) throw new Error(t("telegram.errors.theButtonNeedsAButton", { shown }));
    if (new TextEncoder().encode(id).length > 64) throw new Error(t("telegram.errors.theButtonIdIsLonger", { id }));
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
            name: t("telegram.messages.sendMessage.name"),
            category: t("categories.messages"),
            icon: "send",
            text: t("telegram.messages.sendMessage.text"),
            inputs: { text: text(), chat: chat(), format: format(), buttons: buttons(), topic: topic() },
            output: "telegram-message",
            run: async (i) => ref(await call((a) => a.sendMessage(chatId(i.chat), i.text, { ...parseMode(i.format), ...inlineKeyboard(i.buttons), ...inTopic(i.topic) }))),
        },
        {
            id: "reply-to-message",
            name: t("telegram.messages.replyToMessage.name"),
            category: t("categories.messages"),
            icon: "reply",
            text: t("telegram.messages.replyToMessage.text"),
            inputs: { message: message(), text: text(), format: format(), buttons: buttons() },
            output: "telegram-message",
            run: async (i) => {
                const at = messageRef(i.message);
                return ref(await call((a) => a.sendMessage(at.chat, i.text, { reply_parameters: { message_id: at.id }, ...parseMode(i.format), ...inlineKeyboard(i.buttons) })));
            },
        },
        {
            id: "edit-message",
            name: t("telegram.messages.editMessage.name"),
            category: t("categories.messages"),
            icon: "edit",
            description: t("descriptions.editsAMessageTheBot"),
            text: t("telegram.messages.editMessage.text"),
            inputs: { message: message(), text: text(), format: format(), buttons: buttons() },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((a) => a.editMessageText(at.chat, at.id, i.text, { ...parseMode(i.format), ...inlineKeyboard(i.buttons) }));
            },
        },
        {
            id: "delete-message",
            name: t("telegram.messages.deleteMessage.name"),
            category: t("categories.messages"),
            icon: "delete",
            description: t("telegram.messages.deleteMessage.description"),
            text: t("telegram.messages.deleteMessage.text"),
            inputs: { message: message() },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((a) => a.deleteMessage(at.chat, at.id));
            },
        },
        {
            id: "forward-message",
            name: t("telegram.messages.forwardMessage.name"),
            category: t("categories.messages"),
            icon: "forward",
            text: t("telegram.messages.forwardMessage.text"),
            inputs: { message: message(), chat: chat() },
            output: "telegram-message",
            run: async (i) => {
                const at = messageRef(i.message);
                return ref(await call((a) => a.forwardMessage(chatId(i.chat), at.chat, at.id)));
            },
        },
        {
            id: "pin-message",
            name: t("telegram.messages.pinMessage.name"),
            category: t("categories.messages"),
            icon: "push_pin",
            description: t("telegram.messages.pinMessage.description"),
            text: t("telegram.messages.pinMessage.text"),
            inputs: { message: message(), notify: { type: "boolean", name: t("telegram.messages.pinMessage.inputs.notify.name"), choices: [choice(t("telegram.messages.pinMessage.inputs.notify.choices.tellingEveryone"), true), choice(t("telegram.messages.pinMessage.inputs.notify.choices.quietly"), false)] } },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((a) => a.pinChatMessage(at.chat, at.id, { disable_notification: !i.notify }));
            },
        },
        {
            id: "unpin-message",
            name: t("telegram.messages.unpinMessage.name"),
            category: t("categories.messages"),
            icon: "keep_off",
            text: t("telegram.messages.unpinMessage.text"),
            inputs: { message: message() },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((a) => a.unpinChatMessage(at.chat, at.id));
            },
        },
        {
            id: "send-photo",
            name: t("telegram.messages.sendPhoto.name"),
            category: t("categories.messages"),
            icon: "image",
            description: t("telegram.messages.sendPhoto.description"),
            text: t("telegram.messages.sendPhoto.text"),
            inputs: { url: { type: "url", name: t("names.link") }, chat: chat(), caption: { type: "text", name: t("names.caption"), optional: true, maxLength: CAPTION_MAX } },
            output: "telegram-message",
            run: async (i) => ref(await call((a) => a.sendPhoto(chatId(i.chat), i.url, { ...(optionalText(i.caption) ? { caption: i.caption } : {}) }))),
        },
        {
            id: "send-file",
            name: t("telegram.messages.sendFile.name"),
            category: t("categories.messages"),
            icon: "attach_file",
            description: t("telegram.messages.sendFile.description"),
            text: t("telegram.messages.sendFile.text"),
            inputs: { url: { type: "url", name: t("names.link") }, chat: chat(), caption: { type: "text", name: t("names.caption"), optional: true, maxLength: CAPTION_MAX } },
            output: "telegram-message",
            run: async (i) => ref(await call((a) => a.sendDocument(chatId(i.chat), i.url, { ...(optionalText(i.caption) ? { caption: i.caption } : {}) }))),
        },
        {
            id: "send-location",
            name: t("telegram.messages.sendLocation.name"),
            category: t("categories.messages"),
            icon: "location_on",
            text: t("telegram.messages.sendLocation.text"),
            inputs: {
                latitude: { type: "number", name: t("telegram.messages.sendLocation.inputs.latitude.name"), min: -90, max: 90 },
                longitude: { type: "number", name: t("telegram.messages.sendLocation.inputs.longitude.name"), min: -180, max: 180 },
                chat: chat(),
            },
            output: "telegram-message",
            run: async (i) => ref(await call((a) => a.sendLocation(chatId(i.chat), i.latitude, i.longitude))),
        },
        {
            id: "send-dice",
            name: t("telegram.messages.sendDice.name"),
            category: t("categories.messages"),
            icon: "casino",
            description: t("telegram.messages.sendDice.description"),
            text: t("telegram.messages.sendDice.text"),
            inputs: { emoji: { type: "text", name: t("telegram.messages.sendDice.inputs.emoji.name"), choices: DICE.map((d) => choice(d, d)) }, chat: chat() },
            output: "number",
            outputName: t("telegram.messages.sendDice.output"),
            run: async (i) => (await call((a) => a.sendDice(chatId(i.chat), i.emoji))).dice.value,
        },
        {
            id: "show-typing",
            name: t("telegram.messages.showTyping.name"),
            category: t("categories.messages"),
            icon: "more_horiz",
            description: t("telegram.messages.showTyping.description"),
            text: t("telegram.messages.showTyping.text"),
            inputs: { chat: chat() },
            run: async (i) => {
                await call((a) => a.sendChatAction(chatId(i.chat), "typing"));
            },
        },
        {
            id: "send-poll",
            name: t("telegram.messages.sendPoll.name"),
            category: t("categories.messages"),
            icon: "ballot",
            text: t("telegram.messages.sendPoll.text"),
            inputs: {
                question: { type: "text", name: t("names.question"), maxLength: 300 },
                chat: chat(),
                answers: { type: "list<text>", name: t("names.answers"), description: t("descriptions.2To10") },
                anonymous: anonymous(),
                multiple: { type: "boolean", name: t("names.answersEach"), choices: [choice(t("choices.oneAnswerEach"), false), choice(t("choices.severalAnswersEach"), true)] },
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
            name: t("telegram.messages.sendQuiz.name"),
            category: t("categories.messages"),
            icon: "quiz",
            description: t("telegram.messages.sendQuiz.description"),
            text: t("telegram.messages.sendQuiz.text"),
            inputs: {
                question: { type: "text", name: t("names.question"), maxLength: 300 },
                chat: chat(),
                answers: { type: "list<text>", name: t("names.answers"), description: t("descriptions.2To10") },
                correct: { type: "number", name: t("telegram.messages.sendQuiz.inputs.correct.name"), integer: true, min: 1, max: 10 },
                explanation: { type: "text", name: t("telegram.messages.sendQuiz.inputs.explanation.name"), optional: true, maxLength: 200 },
                anonymous: anonymous(),
            },
            output: "telegram-message",
            run: async (i) => {
                const answers = pollAnswers(i.answers);
                if (i.correct > answers.length) throw new Error(t("telegram.errors.theRightAnswerIsBut", { correct: i.correct, length: answers.length }));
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
            name: t("telegram.reactions.addReaction.name"),
            category: t("categories.reactions"),
            icon: "add_reaction",
            description: t("telegram.reactions.addReaction.description"),
            text: t("telegram.reactions.addReaction.text"),
            inputs: { message: message(), emoji: { type: "text", name: t("names.emoji") } },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((a) => a.setMessageReaction(at.chat, at.id, [{ type: "emoji", emoji: i.emoji }])).catch((err: unknown) => {
                    throw new Error(/^Reaction invalid$/.test(errorMessage(err)) ? t("telegram.errors.reactionNotAllowed", { emoji: String(i.emoji) }) : errorMessage(err));
                });
            },
        },
        // buttons and keyboards
        {
            id: "answer-button-press",
            name: t("telegram.buttonsMenus.answerButtonPress.name"),
            category: t("categories.buttonsMenus"),
            icon: "reply",
            description: t("telegram.buttonsMenus.answerButtonPress.description"),
            text: t("telegram.buttonsMenus.answerButtonPress.text"),
            inputs: {
                press: { type: "telegram-press", name: t("telegram.buttonsMenus.answerButtonPress.inputs.press.name") },
                text: { type: "text", name: t("names.text"), optional: true, maxLength: 200 },
                alert: { type: "boolean", name: t("telegram.buttonsMenus.answerButtonPress.inputs.alert.name"), choices: [choice(t("telegram.buttonsMenus.answerButtonPress.inputs.alert.choices.asANote"), false), choice(t("telegram.buttonsMenus.answerButtonPress.inputs.alert.choices.asAnAlert"), true)] },
            },
            run: (i) => bot.answerPress(String(i.press), optionalText(i.text), i.alert),
        },
        {
            id: "ask-for-reply",
            name: t("telegram.buttonsMenus.askForReply.name"),
            category: t("categories.buttonsMenus"),
            icon: "quickreply",
            description: t("telegram.buttonsMenus.askForReply.description"),
            text: t("telegram.buttonsMenus.askForReply.text"),
            inputs: { text: text(), chat: chat(), hint: { type: "text", name: t("names.hint"), optional: true, maxLength: 64 } },
            output: "telegram-message",
            run: async (i) =>
                ref(await call((a) => a.sendMessage(chatId(i.chat), i.text, { reply_markup: { force_reply: true, ...(optionalText(i.hint) ? { input_field_placeholder: i.hint } : {}) } }))),
        },
        {
            id: "show-reply-keyboard",
            name: t("telegram.buttonsMenus.showReplyKeyboard.name"),
            category: t("categories.buttonsMenus"),
            icon: "keyboard",
            description: t("telegram.buttonsMenus.showReplyKeyboard.description"),
            text: t("telegram.buttonsMenus.showReplyKeyboard.text"),
            inputs: {
                text: text(),
                chat: chat(),
                keys: { type: "list<text>", name: t("telegram.buttonsMenus.showReplyKeyboard.inputs.keys.name") },
                "one-time": { type: "boolean", name: t("telegram.buttonsMenus.showReplyKeyboard.inputs.oneTime.name"), choices: [choice(t("telegram.buttonsMenus.showReplyKeyboard.inputs.oneTime.choices.hiddenOnceUsed"), true), choice(t("telegram.buttonsMenus.showReplyKeyboard.inputs.oneTime.choices.keptUntilHidden"), false)] },
            },
            output: "telegram-message",
            run: async (i) => {
                const keys = (Array.isArray(i.keys) ? i.keys : []).map(String).filter((k: string) => k.trim());
                if (!keys.length) throw new Error(t("telegram.errors.aReplyKeyboardNeedsAt"));
                return ref(await call((a) => a.sendMessage(chatId(i.chat), i.text, { reply_markup: { keyboard: keys.map((k: string) => [{ text: k }]), one_time_keyboard: i["one-time"], resize_keyboard: true } })));
            },
        },
        {
            id: "hide-reply-keyboard",
            name: t("telegram.buttonsMenus.hideReplyKeyboard.name"),
            category: t("categories.buttonsMenus"),
            icon: "keyboard_hide",
            description: t("telegram.buttonsMenus.hideReplyKeyboard.description"),
            text: t("telegram.buttonsMenus.hideReplyKeyboard.text"),
            inputs: { text: text(), chat: chat() },
            output: "telegram-message",
            run: async (i) => ref(await call((a) => a.sendMessage(chatId(i.chat), i.text, { reply_markup: { remove_keyboard: true } }))),
        },
        // members
        {
            id: "ban-user",
            name: t("telegram.members.banUser.name"),
            category: t("categories.members"),
            icon: "block",
            description: t("telegram.members.banUser.description"),
            text: t("telegram.members.banUser.text"),
            inputs: { user: user(), chat: chat() },
            run: async (i) => {
                await call((a) => a.banChatMember(chatId(i.chat), userId(i.user)));
            },
        },
        {
            id: "unban-user",
            name: t("telegram.members.unbanUser.name"),
            category: t("categories.members"),
            icon: "lock_open",
            description: t("telegram.members.unbanUser.description"),
            text: t("telegram.members.unbanUser.text"),
            inputs: { user: user(), chat: chat() },
            run: async (i) => {
                await call((a) => a.unbanChatMember(chatId(i.chat), userId(i.user), { only_if_banned: true }));
            },
        },
        {
            id: "restrict-user",
            name: t("telegram.members.restrictUser.name"),
            category: t("categories.members"),
            icon: "timer",
            description: t("telegram.members.restrictUser.description"),
            text: t("telegram.members.restrictUser.text"),
            inputs: { user: user(), chat: chat(), minutes: { type: "number", name: t("names.minutes"), integer: true, min: 1, max: 525_600 } },
            run: async (i) => {
                const until = Math.floor(Date.now() / 1000) + i.minutes * 60;
                await call((a) => a.restrictChatMember(chatId(i.chat), userId(i.user), NO_PERMISSIONS, { until_date: until }));
            },
        },
        {
            id: "unrestrict-user",
            name: t("telegram.members.unrestrictUser.name"),
            category: t("categories.members"),
            icon: "timer_off",
            description: t("telegram.members.unrestrictUser.description"),
            text: t("telegram.members.unrestrictUser.text"),
            inputs: { user: user(), chat: chat() },
            run: async (i) => {
                await call((a) => a.restrictChatMember(chatId(i.chat), userId(i.user), ALL_PERMISSIONS));
            },
        },
        {
            id: "promote-user",
            name: t("telegram.members.promoteUser.name"),
            category: t("categories.members"),
            icon: "shield_person",
            description: t("telegram.members.promoteUser.description"),
            text: t("telegram.members.promoteUser.text"),
            inputs: { user: user(), chat: chat(), title: { type: "text", name: t("names.title"), optional: true, maxLength: 16 } },
            run: async (i) => {
                const where = chatId(i.chat);
                const who = userId(i.user);
                await call((a) => a.promoteChatMember(where, who, ADMIN_RIGHTS));
                if (optionalText(i.title)) await call((a) => a.setChatAdministratorCustomTitle(where, who, i.title));
            },
        },
        {
            id: "approve-join-request",
            name: t("telegram.members.approveJoinRequest.name"),
            category: t("categories.members"),
            icon: "how_to_reg",
            text: t("telegram.members.approveJoinRequest.text"),
            inputs: { user: user(), chat: chat() },
            run: async (i) => {
                await call((a) => a.approveChatJoinRequest(chatId(i.chat), userId(i.user)));
            },
        },
        {
            id: "decline-join-request",
            name: t("telegram.members.declineJoinRequest.name"),
            category: t("categories.members"),
            icon: "person_off",
            text: t("telegram.members.declineJoinRequest.text"),
            inputs: { user: user(), chat: chat() },
            run: async (i) => {
                await call((a) => a.declineChatJoinRequest(chatId(i.chat), userId(i.user)));
            },
        },
        // chats
        {
            id: "set-chat-title",
            name: t("telegram.chats.setChatTitle.name"),
            category: t("categories.chats"),
            icon: "edit",
            text: t("telegram.chats.setChatTitle.text"),
            inputs: { chat: chat(), title: { type: "text", name: t("names.title"), maxLength: 128 } },
            run: async (i) => {
                await call((a) => a.setChatTitle(chatId(i.chat), i.title));
            },
        },
        {
            id: "set-chat-description",
            name: t("telegram.chats.setChatDescription.name"),
            category: t("categories.chats"),
            icon: "subject",
            description: t("telegram.chats.setChatDescription.description"),
            text: t("telegram.chats.setChatDescription.text"),
            inputs: { chat: chat(), description: { type: "text", name: t("names.description"), optional: true, maxLength: 255 } },
            run: async (i) => {
                await call((a) => a.setChatDescription(chatId(i.chat), i.description ?? ""));
            },
        },
        {
            id: "create-invite-link",
            name: t("telegram.chats.createInviteLink.name"),
            category: t("categories.chats"),
            icon: "link",
            description: t("telegram.chats.createInviteLink.description"),
            text: t("telegram.chats.createInviteLink.text"),
            inputs: {
                name: { type: "text", name: t("names.name"), optional: true, maxLength: 32 },
                chat: chat(),
                limit: { type: "number", name: t("telegram.chats.createInviteLink.inputs.limit.name"), integer: true, min: 0, max: 99_999 },
                hours: { type: "number", name: t("names.hours"), integer: true, min: 0, max: 8_760 },
            },
            output: "url",
            outputName: t("telegram.chats.createInviteLink.output"),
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
            name: t("telegram.chats.leaveChat.name"),
            category: t("categories.chats"),
            icon: "logout",
            text: t("telegram.chats.leaveChat.text"),
            dangerous: true,
            inputs: { chat: chat() },
            run: async (i) => {
                await call((a) => a.leaveChat(chatId(i.chat)));
            },
        },
        {
            id: "create-topic",
            name: t("telegram.chats.createTopic.name"),
            category: t("categories.chats"),
            icon: "add_comment",
            description: t("telegram.chats.createTopic.description"),
            text: t("telegram.chats.createTopic.text"),
            inputs: { name: { type: "text", name: t("names.name"), maxLength: 128 }, chat: chat() },
            output: "number",
            outputName: t("telegram.chats.createTopic.output"),
            run: async (i) => (await call((a) => a.createForumTopic(chatId(i.chat), i.name))).message_thread_id,
        },
        {
            id: "close-topic",
            name: t("telegram.chats.closeTopic.name"),
            category: t("categories.chats"),
            icon: "lock",
            text: t("telegram.chats.closeTopic.text"),
            inputs: { topic: { type: "number", name: t("names.topic"), integer: true, min: 1 }, chat: chat() },
            run: async (i) => {
                await call((a) => a.closeForumTopic(chatId(i.chat), i.topic));
            },
        },
        {
            id: "rename-topic",
            name: t("telegram.chats.renameTopic.name"),
            category: t("categories.chats"),
            icon: "edit",
            text: t("telegram.chats.renameTopic.text"),
            inputs: { topic: { type: "number", name: t("names.topic"), integer: true, min: 1 }, chat: chat(), name: { type: "text", name: t("names.name"), maxLength: 128 } },
            run: async (i) => {
                await call((a) => a.editForumTopic(chatId(i.chat), i.topic, { name: i.name }));
            },
        },
    ];

    // by its event's id: like the event, it names the same command after it's made again
    const commandInput = {
        type: "text",
        name: t("names.command"),
        choices: () => bot.commands().map((command) => choice(`/${command.name}`, commandEventId(command))),
    } as const;
    const commandOf = (value: unknown): SlashCommandDefinition => {
        const found = bot.commands().find((command) => commandEventId(command) === value);
        if (!found) throw new Error(t("slack.errors.theBotHasNoSuch"));
        return found;
    };
    const values: BlockValueDefinition<Inputs>[] = [
        { id: "username", name: t("names.botUsername"), category: t("categories.bot"), icon: "alternate_email", description: t("telegram.bot.username.description"), type: "text", read: () => bot.username() },
        {
            id: "start-link",
            name: t("telegram.bot.startLink.name"),
            category: t("categories.bot"),
            icon: "link",
            description: t("telegram.bot.startLink.description"),
            text: t("telegram.bot.startLink.text"),
            inputs: { payload: { type: "text", name: t("telegram.bot.startLink.inputs.payload.name"), maxLength: 64 } },
            type: "url",
            read: (i) => {
                const payload = String(i.payload ?? "");
                if (!START_PAYLOAD.test(payload)) throw new Error(t("telegram.errors.cantBeAStartLinks", { payload }));
                return `https://t.me/${bot.username()}?start=${payload}`;
            },
        },
        {
            id: "add-to-group-link",
            name: t("telegram.bot.addToGroupLink.name"),
            category: t("categories.bot"),
            icon: "group_add",
            description: t("telegram.bot.addToGroupLink.description"),
            type: "url",
            read: () => `https://t.me/${bot.username()}?startgroup=true`,
        },
        {
            id: "chat-member-count",
            name: t("telegram.chats.chatMemberCount.name"),
            category: t("categories.chats"),
            icon: "group",
            text: t("telegram.chats.chatMemberCount.text"),
            inputs: { chat: chat() },
            type: "number",
            read: (i) => call((a) => a.getChatMemberCount(chatId(i.chat))),
        },
        { id: "status", name: t("names.status"), category: t("categories.bot"), icon: "radio_button_checked", description: t("descriptions.onlineConnectingOfflineOrTurned"), type: "text", changes: true, read: () => bot.status() },
        { id: "uptime", name: t("names.uptime"), category: t("categories.bot"), icon: "timer", description: t("descriptions.howLongTheBotHas"), type: "duration", read: () => bot.uptime() },
        {
            id: "commands-last-day",
            name: t("telegram.slashCommands.commandsLastDay.name"),
            category: t("categories.slashCommands"),
            icon: "bar_chart",
            description: t("telegram.slashCommands.commandsLastDay.description"),
            type: "number",
            read: () => bot.activity().total,
        },
        {
            id: "command-uses",
            name: t("telegram.slashCommands.commandUses.name"),
            category: t("categories.slashCommands"),
            icon: "tag",
            description: t("descriptions.countedSinceBotCreatorStarted"),
            text: t("telegram.slashCommands.commandUses.text"),
            inputs: { command: commandInput },
            type: "number",
            read: (i) => bot.commandUses(commandOf(i.command))?.count ?? 0,
        },
        {
            id: "command-last-used",
            name: t("telegram.slashCommands.commandLastUsed.name"),
            category: t("categories.slashCommands"),
            icon: "history",
            description: t("descriptions.sinceBotCreatorStarted"),
            text: t("telegram.slashCommands.commandLastUsed.text"),
            inputs: { command: commandInput },
            type: "timestamp",
            read: (i) => {
                const command = commandOf(i.command);
                const uses = bot.commandUses(command);
                if (!uses) throw new Error(t("discord.errors.hasntBeenUsedSinceBot", { name: command.name }));
                return uses.last;
            },
        },
        // builders: they never reach Telegram until a message carries them
        {
            id: "create-button",
            name: t("names.button"),
            category: t("categories.buttonsMenus"),
            icon: "smart_button",
            description: t("telegram.buttonsMenus.createButton.description"),
            text: t("telegram.buttonsMenus.createButton.text"),
            inputs: {
                label: { type: "text", name: t("names.label"), maxLength: 64 },
                "button-id": { type: "text", name: t("names.buttonID"), optional: true, maxLength: 64 },
                url: { type: "url", name: t("names.link"), optional: true },
            },
            type: "telegram-button",
            read: (i): TelegramButton => ({ kind: "button", button: buildButton(i.label, i["button-id"], i.url) }),
        },
        {
            id: "create-button-row",
            name: t("telegram.buttonsMenus.createButtonRow.name"),
            category: t("categories.buttonsMenus"),
            icon: "view_week",
            description: t("telegram.buttonsMenus.createButtonRow.description"),
            text: t("telegram.buttonsMenus.createButtonRow.text"),
            inputs: { buttons: { type: "list<telegram-button>", name: t("names.buttons") } },
            type: "telegram-button",
            read: (i): TelegramButton => {
                const items = (Array.isArray(i.buttons) ? i.buttons : []) as TelegramButton[];
                if (!items.length) throw new Error(t("telegram.errors.aButtonRowNeedsAt"));
                if (items.some((item) => item?.kind !== "button")) throw new Error(t("telegram.errors.aButtonRowHoldsButtons"));
                if (items.length > 8) throw new Error(t("telegram.errors.aRowHasAtMost"));
                return { kind: "row", buttons: items.map((item) => (item as { button: InlineKeyboardButton }).button) };
            },
        },
    ];
    return { commands, values, events: staticEvents() };
}

function pollAnswers(raw: unknown): string[] {
    const answers = (Array.isArray(raw) ? raw : []).map((a) => String(a).trim()).filter(Boolean);
    if (answers.length < 2 || answers.length > 10) throw new Error(t("telegram.errors.aPollHas2To", { length: answers.length }));
    return answers;
}

/** Tells Blocks when the bot's status changed, each time the session says something did: call the result then. */
export function telegramValueChanges(blocks: BlocksProjectHandle, bot: TelegramBlocksHost, noteProblem: (text: string) => void): () => void {
    let last = bot.status();
    return () => {
        const next = bot.status();
        if (next === last) return;
        last = next;
        blocks.changed("status").catch((err) => noteProblem(t("slack.errors.theChangeToStatusDid", { error: errorMessage(err) })));
    };
}
