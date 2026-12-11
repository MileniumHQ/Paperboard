// One Slack bot's commands and values, bound to its live session, and the
// builders (buttons, text fields) only its flows use. Each block is one Web
// API call; this file says what it takes and gives.
import { t } from "../lang";
import type { ChatPostMessageArguments, WebClient } from "@slack/web-api";
import type { BlockCommandDefinition, BlockSet, BlockValueDefinition, BlocksProjectHandle } from "@mileniumhq/paperapi";
import { errorMessage } from "@mileniumhq/paperapi";
import type { CommandActivity, CommandUses } from "../commandActivity";
import type { BotStatus } from "../blocks/bots";
import { VISIBILITY, choice } from "../blocks/builders";
import { commandEventId } from "../blocks/events";
import type { SlashCommandDefinition } from "../types";
import { slackCall } from "./api";
import { channelId, messageRef, slackUserId, type SlackMessageRef } from "./blockTypes";
import { SLACK_MODAL_FIELDS, staticEvents } from "./events";

/** What a Slack bot's blocks run against. */
export interface SlackBlocksHost {
    /** the live Web API client, or why there is none */
    web(): WebClient;
    /** the workspace's name, as of the login */
    workspace(): string;
    status(): BotStatus;
    uptime(): number;
    commands(): SlashCommandDefinition[];
    activity(): CommandActivity;
    commandUses(command: SlashCommandDefinition): CommandUses | undefined;
    /** answers an interaction at its response_url */
    respond(interaction: string, body: Record<string, unknown>): Promise<void>;
    /** the trigger an interaction can open a modal with */
    triggerId(interaction: string): string;
}

type Inputs = Record<string, any>;

/** what a message's blocks are, as Slack's client types them */
type MessageBlocks = Extract<ChatPostMessageArguments, { blocks: unknown }>["blocks"];

/** A button as Button builds it: the element an actions block holds. */
interface SlackButton {
    kind: "slack-button";
    element: { type: "button"; text: { type: "plain_text"; text: string }; action_id: string; url?: string; style?: "primary" | "danger" };
}

/** A text field as Text Field builds it. */
interface SlackTextField {
    kind: "slack-text-field";
    label: string;
    hint?: string;
    multiline: boolean;
    required: boolean;
}

// Slack's limits: a section's text, a message's text, an actions block's buttons
const SECTION_MAX = 3000;
const TEXT_MAX = 4000;
const BUTTONS_MAX = 25;

const channel = () => ({ type: "slack-channel", name: t("names.channel") } as const);
const user = () => ({ type: "slack-user", name: t("names.user") } as const);
const message = () => ({ type: "slack-message", name: t("names.message") } as const);
const interaction = () => ({ type: "slack-interaction", name: t("names.interaction") } as const);
const text = () => ({ type: "text", name: t("names.text"), maxLength: TEXT_MAX } as const);
const buttons = () => ({ type: "list<slack-button>", name: t("names.buttons"), optional: true } as const);
const emoji = () => ({ type: "text", name: t("names.emoji"), description: t("descriptions.itsNameAsThumbsup") } as const);

/** The message's text, and its buttons under it: Slack shows blocks over the text, so the text goes in a section too. */
export function messageBody(content: unknown, items: unknown): { text: string; blocks?: MessageBlocks } {
    const words = typeof content === "string" ? content : "";
    if (items === undefined || items === null) return { text: words };
    if (!Array.isArray(items)) throw new Error(t("slack.errors.buttonsMustBeAList"));
    if (!items.length) return { text: words };
    const elements = (items as SlackButton[]).map((item) => {
        if (item?.kind !== "slack-button") throw new Error(t("slack.errors.buttonsOnlyTakesSlacksButton"));
        return item.element;
    });
    if (elements.length > BUTTONS_MAX) throw new Error(t("slack.errors.aMessageHasAtMost", { max: BUTTONS_MAX }));
    if (words.length > SECTION_MAX) throw new Error(t("slack.errors.aMessageWithButtonsHas", { max: SECTION_MAX }));
    const blocks: MessageBlocks = [{ type: "actions", elements }];
    if (words) blocks.unshift({ type: "section", text: { type: "mrkdwn", text: words } });
    return { text: words, blocks };
}

/** Slack names a reaction without its colons. */
const emojiName = (value: unknown) => String(value ?? "").trim().replace(/^:|:$/g, "");

const ref = (channelOf: string, ts: string | undefined): SlackMessageRef => {
    if (!ts) throw new Error(t("slack.errors.slackDidntSayWhichMessage"));
    return { id: ts, channel: channelOf };
};

/** The commands, values and events of one Slack bot, bound to it. */
export function slackBlocks(bot: SlackBlocksHost): BlockSet {
    const call = <T>(run: (web: WebClient) => Promise<T>) => slackCall(() => run(bot.web()));
    const commands: BlockCommandDefinition<Inputs>[] = [
        // messages
        {
            id: "send-message",
            name: t("slack.messages.sendMessage.name"),
            category: t("categories.messages"),
            icon: "send",
            description: t("slack.messages.sendMessage.description"),
            text: t("slack.messages.sendMessage.text"),
            inputs: { text: text(), channel: channel(), buttons: buttons() },
            output: "slack-message",
            run: async (i) => {
                const to = channelId(i.channel);
                const sent = await call((w) => w.chat.postMessage({ channel: to, ...messageBody(i.text, i.buttons) }));
                return ref(sent.channel ?? to, sent.ts);
            },
        },
        {
            id: "reply-in-thread",
            name: t("slack.messages.replyInThread.name"),
            category: t("categories.messages"),
            icon: "reply",
            text: t("slack.messages.replyInThread.text"),
            inputs: { message: message(), text: text(), broadcast: { type: "boolean", name: t("slack.messages.replyInThread.inputs.broadcast.name"), choices: [choice(t("slack.messages.replyInThread.inputs.broadcast.choices.inTheThreadOnly"), false), choice(t("slack.messages.replyInThread.inputs.broadcast.choices.alsoSentToTheChannel"), true)] } },
            output: "slack-message",
            run: async (i) => {
                const at = messageRef(i.message);
                const sent = await call((w) => w.chat.postMessage({ channel: at.channel, thread_ts: at.id, text: i.text, reply_broadcast: i.broadcast }));
                return ref(at.channel, sent.ts);
            },
        },
        {
            id: "send-ephemeral",
            name: t("slack.messages.sendEphemeral.name"),
            category: t("categories.messages"),
            icon: "visibility",
            description: t("slack.messages.sendEphemeral.description"),
            text: t("slack.messages.sendEphemeral.text"),
            inputs: { text: text(), user: user(), channel: channel() },
            run: async (i) => {
                await call((w) => w.chat.postEphemeral({ channel: channelId(i.channel), user: slackUserId(i.user), text: i.text }));
            },
        },
        {
            id: "send-dm",
            name: t("slack.messages.sendDm.name"),
            category: t("categories.messages"),
            icon: "person",
            text: t("slack.messages.sendDm.text"),
            inputs: { text: text(), user: user(), buttons: buttons() },
            output: "slack-message",
            run: async (i) => {
                const opened = await call((w) => w.conversations.open({ users: slackUserId(i.user) }));
                const to = opened.channel?.id;
                if (!to) throw new Error(t("slack.errors.slackDidntOpenADirect"));
                const sent = await call((w) => w.chat.postMessage({ channel: to, ...messageBody(i.text, i.buttons) }));
                return ref(to, sent.ts);
            },
        },
        {
            id: "edit-message",
            name: t("slack.messages.editMessage.name"),
            category: t("categories.messages"),
            icon: "edit",
            description: t("descriptions.editsAMessageTheBot"),
            text: t("slack.messages.editMessage.text"),
            inputs: { message: message(), text: text(), buttons: buttons() },
            run: async (i) => {
                const at = messageRef(i.message);
                const body = messageBody(i.text, i.buttons);
                await call((w) => w.chat.update({ channel: at.channel, ts: at.id, text: body.text, blocks: body.blocks ?? [] }));
            },
        },
        {
            id: "delete-message",
            name: t("slack.messages.deleteMessage.name"),
            category: t("categories.messages"),
            icon: "delete",
            description: t("slack.messages.deleteMessage.description"),
            text: t("slack.messages.deleteMessage.text"),
            inputs: { message: message() },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((w) => w.chat.delete({ channel: at.channel, ts: at.id }));
            },
        },
        {
            id: "schedule-message",
            name: t("slack.messages.scheduleMessage.name"),
            category: t("categories.messages"),
            icon: "schedule_send",
            description: t("slack.messages.scheduleMessage.description"),
            text: t("slack.messages.scheduleMessage.text"),
            inputs: { text: text(), channel: channel(), at: { type: "timestamp", name: t("slack.messages.scheduleMessage.inputs.at.name") } },
            output: "text",
            outputName: t("slack.messages.scheduleMessage.output"),
            run: async (i) => {
                const scheduled = await call((w) => w.chat.scheduleMessage({ channel: channelId(i.channel), text: i.text, post_at: Math.floor(Number(i.at) / 1000) }));
                if (!scheduled.scheduled_message_id) throw new Error(t("slack.errors.slackDidntSayItScheduled"));
                return scheduled.scheduled_message_id;
            },
        },
        {
            id: "pin-message",
            name: t("slack.messages.pinMessage.name"),
            category: t("categories.messages"),
            icon: "push_pin",
            text: t("slack.messages.pinMessage.text"),
            inputs: { message: message() },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((w) => w.pins.add({ channel: at.channel, timestamp: at.id }));
            },
        },
        {
            id: "unpin-message",
            name: t("slack.messages.unpinMessage.name"),
            category: t("categories.messages"),
            icon: "keep_off",
            text: t("slack.messages.unpinMessage.text"),
            inputs: { message: message() },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((w) => w.pins.remove({ channel: at.channel, timestamp: at.id }));
            },
        },
        // reactions
        {
            id: "add-reaction",
            name: t("slack.reactions.addReaction.name"),
            category: t("categories.reactions"),
            icon: "add_reaction",
            text: t("slack.reactions.addReaction.text"),
            inputs: { message: message(), emoji: emoji() },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((w) => w.reactions.add({ channel: at.channel, timestamp: at.id, name: emojiName(i.emoji) }));
            },
        },
        {
            id: "remove-reaction",
            name: t("slack.reactions.removeReaction.name"),
            category: t("categories.reactions"),
            icon: "heart_broken",
            description: t("slack.reactions.removeReaction.description"),
            text: t("slack.reactions.removeReaction.text"),
            inputs: { emoji: emoji(), message: message() },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((w) => w.reactions.remove({ channel: at.channel, timestamp: at.id, name: emojiName(i.emoji) }));
            },
        },
        // interactions
        {
            id: "respond-to-interaction",
            name: t("slack.responses.respondToInteraction.name"),
            category: t("categories.responses"),
            icon: "reply",
            description: t("slack.responses.respondToInteraction.description"),
            text: t("slack.responses.respondToInteraction.text"),
            inputs: {
                interaction: interaction(),
                text: text(),
                buttons: buttons(),
                ephemeral: { type: "boolean", name: t("names.visibility"), choices: VISIBILITY() },
                replace: { type: "boolean", name: t("slack.responses.respondToInteraction.inputs.replace.name"), choices: [choice(t("slack.responses.respondToInteraction.inputs.replace.choices.asANewMessage"), false), choice(t("slack.responses.respondToInteraction.inputs.replace.choices.replacingTheOriginal"), true)] },
            },
            run: (i) =>
                bot.respond(String(i.interaction), { ...messageBody(i.text, i.buttons), response_type: i.ephemeral ? "ephemeral" : "in_channel", replace_original: i.replace }),
        },
        {
            id: "open-modal",
            name: t("slack.modals.openModal.name"),
            category: t("categories.modals"),
            icon: "dynamic_form",
            description: t("slack.modals.openModal.description", { max: SLACK_MODAL_FIELDS }),
            text: t("slack.modals.openModal.text"),
            inputs: {
                title: { type: "text", name: t("names.title"), maxLength: 24 },
                "callback-id": { type: "text", name: t("names.callbackID"), maxLength: 255 },
                fields: { type: "list<slack-text-field>", name: t("names.textFields") },
                interaction: interaction(),
            },
            run: async (i) => {
                const fields = (Array.isArray(i.fields) ? i.fields : []) as SlackTextField[];
                if (!fields.length || fields.length > SLACK_MODAL_FIELDS) throw new Error(t("slack.errors.aModalHas1To", { max: SLACK_MODAL_FIELDS, length: fields.length }));
                if (fields.some((f) => f?.kind !== "slack-text-field")) throw new Error(t("slack.errors.textFieldsOnlyTakesSlacks"));
                const triggerId = bot.triggerId(String(i.interaction));
                await call((w) =>
                    w.views.open({
                        trigger_id: triggerId,
                        view: {
                            type: "modal",
                            callback_id: i["callback-id"],
                            title: { type: "plain_text", text: i.title },
                            submit: { type: "plain_text", text: "Submit" },
                            blocks: fields.map((f, n) => ({
                                type: "input",
                                block_id: `field-${n + 1}`,
                                optional: !f.required,
                                label: { type: "plain_text", text: f.label },
                                element: { type: "plain_text_input", action_id: "value", multiline: f.multiline, ...(f.hint ? { placeholder: { type: "plain_text", text: f.hint } } : {}) },
                            })),
                        },
                    }),
                );
            },
        },
        // channels
        {
            id: "create-channel",
            name: t("slack.channels.createChannel.name"),
            category: t("categories.channels"),
            icon: "add_comment",
            description: t("slack.channels.createChannel.description"),
            text: t("slack.channels.createChannel.text"),
            inputs: { kind: { type: "boolean", name: t("names.kind"), choices: [choice(t("slack.channels.createChannel.inputs.kind.choices.aPublic"), false), choice(t("slack.channels.createChannel.inputs.kind.choices.aPrivate"), true)] }, name: { type: "text", name: t("names.name"), maxLength: 80 } },
            output: "slack-channel",
            run: async (i) => {
                const made = await call((w) => w.conversations.create({ name: i.name, is_private: i.kind }));
                if (!made.channel?.id) throw new Error(t("slack.errors.slackDidntSayWhichChannel"));
                return made.channel.id;
            },
        },
        {
            id: "archive-channel",
            name: t("slack.channels.archiveChannel.name"),
            category: t("categories.channels"),
            icon: "archive",
            text: t("slack.channels.archiveChannel.text"),
            inputs: { channel: channel() },
            run: async (i) => {
                await call((w) => w.conversations.archive({ channel: channelId(i.channel) }));
            },
        },
        {
            id: "invite-to-channel",
            name: t("slack.channels.inviteToChannel.name"),
            category: t("categories.channels"),
            icon: "person_add",
            description: t("slack.channels.inviteToChannel.description"),
            text: t("slack.channels.inviteToChannel.text"),
            inputs: { user: user(), channel: channel() },
            run: async (i) => {
                await call((w) => w.conversations.invite({ channel: channelId(i.channel), users: slackUserId(i.user) }));
            },
        },
        {
            id: "remove-from-channel",
            name: t("slack.channels.removeFromChannel.name"),
            category: t("categories.channels"),
            icon: "person_remove",
            text: t("slack.channels.removeFromChannel.text"),
            inputs: { user: user(), channel: channel() },
            run: async (i) => {
                await call((w) => w.conversations.kick({ channel: channelId(i.channel), user: slackUserId(i.user) }));
            },
        },
        {
            id: "set-channel-topic",
            name: t("slack.channels.setChannelTopic.name"),
            category: t("categories.channels"),
            icon: "subject",
            description: t("descriptions.anEmptyTopicClearsIt"),
            text: t("slack.channels.setChannelTopic.text"),
            inputs: { channel: channel(), topic: { type: "text", name: t("names.topic"), optional: true, maxLength: 250 } },
            run: async (i) => {
                await call((w) => w.conversations.setTopic({ channel: channelId(i.channel), topic: i.topic ?? "" }));
            },
        },
        {
            id: "set-channel-purpose",
            name: t("slack.channels.setChannelPurpose.name"),
            category: t("categories.channels"),
            icon: "description",
            description: t("slack.channels.setChannelPurpose.description"),
            text: t("slack.channels.setChannelPurpose.text"),
            inputs: { channel: channel(), purpose: { type: "text", name: t("names.description"), optional: true, maxLength: 250 } },
            run: async (i) => {
                await call((w) => w.conversations.setPurpose({ channel: channelId(i.channel), purpose: i.purpose ?? "" }));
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
        { id: "status", name: t("names.status"), category: t("categories.bot"), icon: "radio_button_checked", description: t("descriptions.onlineConnectingOfflineOrTurned"), type: "text", changes: true, read: () => bot.status() },
        { id: "uptime", name: t("names.uptime"), category: t("categories.bot"), icon: "timer", description: t("descriptions.howLongTheBotHas"), type: "duration", read: () => bot.uptime() },
        { id: "workspace", name: t("slack.bot.workspace.name"), category: t("categories.bot"), icon: "workspaces", description: t("slack.bot.workspace.description"), type: "text", read: () => bot.workspace() },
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
            text: t("slack.slashCommands.commandUses.text"),
            inputs: { command: commandInput },
            type: "number",
            read: (i) => bot.commandUses(commandOf(i.command))?.count ?? 0,
        },
        {
            id: "command-last-used",
            name: t("names.whenASlashCommandWasLastUsed"),
            category: t("categories.slashCommands"),
            icon: "history",
            description: t("descriptions.sinceBotCreatorStarted"),
            text: t("slack.slashCommands.commandLastUsed.text"),
            inputs: { command: commandInput },
            type: "timestamp",
            read: (i) => {
                const command = commandOf(i.command);
                const uses = bot.commandUses(command);
                if (!uses) throw new Error(t("discord.errors.hasntBeenUsedSinceBot", { name: command.name }));
                return uses.last;
            },
        },
        // builders: they never reach Slack until a message or modal carries them
        {
            id: "create-button",
            name: t("names.button"),
            category: t("categories.buttonsMenus"),
            icon: "smart_button",
            description: t("slack.buttonsMenus.createButton.description"),
            text: t("slack.buttonsMenus.createButton.text"),
            inputs: {
                style: { type: "text", name: t("names.style"), choices: [choice(t("slack.buttonsMenus.createButton.inputs.style.choices.default"), "default"), choice(t("choices.primary"), "primary"), choice(t("choices.danger"), "danger")] },
                label: { type: "text", name: t("names.label"), maxLength: 75 },
                "action-id": { type: "text", name: t("names.actionID"), maxLength: 255 },
                url: { type: "url", name: t("names.link"), optional: true },
            },
            type: "slack-button",
            read: (i): SlackButton => {
                const label = String(i.label ?? "").trim();
                if (!label) throw new Error(t("slack.errors.aButtonNeedsALabel"));
                const action = String(i["action-id"] ?? "").trim();
                if (!action) throw new Error(t("slack.errors.theButtonNeedsAnAction", { label }));
                const url = typeof i.url === "string" && i.url.trim() ? i.url.trim() : undefined;
                if (url && !/^https?:\/\//i.test(url)) throw new Error(t("slack.errors.isntALinkASlack", { url }));
                if (i.style !== "default" && i.style !== "primary" && i.style !== "danger") throw new Error(t("slack.errors.isntAButtonStyleDefault", { style: String(i.style) }));
                return {
                    kind: "slack-button",
                    element: { type: "button", text: { type: "plain_text", text: label }, action_id: action, ...(url ? { url } : {}), ...(i.style === "default" ? {} : { style: i.style }) },
                };
            },
        },
        {
            id: "create-text-field",
            name: t("names.textField"),
            category: t("categories.modals"),
            icon: "text_fields",
            description: t("slack.modals.createTextField.description", { max: SLACK_MODAL_FIELDS }),
            text: t("slack.modals.createTextField.text"),
            inputs: {
                style: { type: "boolean", name: t("names.style"), choices: [choice(t("choices.oneLine"), false), choice(t("choices.paragraph"), true)] },
                label: { type: "text", name: t("names.label"), maxLength: 2000 },
                hint: { type: "text", name: t("names.hint"), optional: true, maxLength: 150 },
                required: { type: "boolean", name: t("names.required"), choices: [choice(t("choices.required"), true), choice(t("choices.optional"), false)] },
            },
            type: "slack-text-field",
            read: (i): SlackTextField => {
                const label = String(i.label ?? "").trim();
                if (!label) throw new Error(t("slack.errors.aTextFieldNeedsA"));
                return { kind: "slack-text-field", label, ...(typeof i.hint === "string" && i.hint.trim() ? { hint: i.hint.trim() } : {}), multiline: Boolean(i.style), required: Boolean(i.required) };
            },
        },
    ];
    return { commands, values, events: staticEvents() };
}

/** Tells Blocks when the bot's status changed, each time the session says something did: call the result then. */
export function slackValueChanges(blocks: BlocksProjectHandle, bot: SlackBlocksHost, noteProblem: (text: string) => void): () => void {
    let last = bot.status();
    return () => {
        const next = bot.status();
        if (next === last) return;
        last = next;
        blocks.changed("status").catch((err) => noteProblem(t("slack.errors.theChangeToStatusDid", { error: errorMessage(err) })));
    };
}
