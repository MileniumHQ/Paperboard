// One Slack bot's commands and values, bound to its live session, and the
// builders (buttons, text fields) only its flows use. Each block is one Web
// API call; this file says what it takes and gives.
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

const channel = { type: "slack-channel", name: "Channel" } as const;
const user = { type: "slack-user", name: "User" } as const;
const message = { type: "slack-message", name: "Message" } as const;
const interaction = { type: "slack-interaction", name: "Interaction" } as const;
const text = { type: "text", name: "Text", maxLength: TEXT_MAX } as const;
const buttons = { type: "list<slack-button>", name: "Buttons", optional: true } as const;
const emoji = { type: "text", name: "Emoji", description: "Its name, as thumbsup" } as const;

/** The message's text, and its buttons under it: Slack shows blocks over the text, so the text goes in a section too. */
export function messageBody(content: unknown, items: unknown): { text: string; blocks?: MessageBlocks } {
    const words = typeof content === "string" ? content : "";
    if (items === undefined || items === null) return { text: words };
    if (!Array.isArray(items)) throw new Error("Buttons must be a list");
    if (!items.length) return { text: words };
    const elements = (items as SlackButton[]).map((item) => {
        if (item?.kind !== "slack-button") throw new Error("Buttons only takes Slack's Button");
        return item.element;
    });
    if (elements.length > BUTTONS_MAX) throw new Error(`A message has at most ${BUTTONS_MAX} buttons`);
    if (words.length > SECTION_MAX) throw new Error(`A message with buttons has at most ${SECTION_MAX} characters`);
    const blocks: MessageBlocks = [{ type: "actions", elements }];
    if (words) blocks.unshift({ type: "section", text: { type: "mrkdwn", text: words } });
    return { text: words, blocks };
}

/** Slack names a reaction without its colons. */
const emojiName = (value: unknown) => String(value ?? "").trim().replace(/^:|:$/g, "");

const ref = (channelOf: string, ts: string | undefined): SlackMessageRef => {
    if (!ts) throw new Error("Slack didn't say which message it sent");
    return { id: ts, channel: channelOf };
};

/** The commands, values and events of one Slack bot, bound to it. */
export function slackBlocks(bot: SlackBlocksHost): BlockSet {
    const call = <T>(run: (web: WebClient) => Promise<T>) => slackCall(() => run(bot.web()));
    const commands: BlockCommandDefinition<Inputs>[] = [
        // messages
        {
            id: "send-message",
            name: "Send Message",
            category: "Messages",
            icon: "send",
            description: "The bot must be in the channel, or the channel public",
            text: "Send {text} to {channel} with {buttons}",
            inputs: { text, channel, buttons },
            output: "slack-message",
            run: async (i) => {
                const to = channelId(i.channel);
                const sent = await call((w) => w.chat.postMessage({ channel: to, ...messageBody(i.text, i.buttons) }));
                return ref(sent.channel ?? to, sent.ts);
            },
        },
        {
            id: "reply-in-thread",
            name: "Reply in Thread",
            category: "Messages",
            icon: "reply",
            text: "Reply to {message} in its thread with {text}, {broadcast}",
            inputs: { message, text, broadcast: { type: "boolean", name: "Also in Channel", choices: [choice("in the thread only", false), choice("also sent to the channel", true)] } },
            output: "slack-message",
            run: async (i) => {
                const at = messageRef(i.message);
                const sent = await call((w) => w.chat.postMessage({ channel: at.channel, thread_ts: at.id, text: i.text, reply_broadcast: i.broadcast }));
                return ref(at.channel, sent.ts);
            },
        },
        {
            id: "send-ephemeral",
            name: "Send Message Only One Person Sees",
            category: "Messages",
            icon: "visibility",
            description: "Only they see it, until they reload Slack. It can't be edited or deleted afterwards",
            text: "Show {text} to {user} in {channel}",
            inputs: { text, user, channel },
            run: async (i) => {
                await call((w) => w.chat.postEphemeral({ channel: channelId(i.channel), user: slackUserId(i.user), text: i.text }));
            },
        },
        {
            id: "send-dm",
            name: "Send Direct Message",
            category: "Messages",
            icon: "person",
            text: "Send {text} to {user} directly with {buttons}",
            inputs: { text, user, buttons },
            output: "slack-message",
            run: async (i) => {
                const opened = await call((w) => w.conversations.open({ users: slackUserId(i.user) }));
                const to = opened.channel?.id;
                if (!to) throw new Error("Slack didn't open a direct message");
                const sent = await call((w) => w.chat.postMessage({ channel: to, ...messageBody(i.text, i.buttons) }));
                return ref(to, sent.ts);
            },
        },
        {
            id: "edit-message",
            name: "Edit Message",
            category: "Messages",
            icon: "edit",
            description: "Edits a message the bot sent. Without buttons, its buttons go",
            text: "Edit {message} to say {text} with {buttons}",
            inputs: { message, text, buttons },
            run: async (i) => {
                const at = messageRef(i.message);
                const body = messageBody(i.text, i.buttons);
                await call((w) => w.chat.update({ channel: at.channel, ts: at.id, text: body.text, blocks: body.blocks ?? [] }));
            },
        },
        {
            id: "delete-message",
            name: "Delete Message",
            category: "Messages",
            icon: "delete",
            description: "A message the bot sent",
            text: "Delete {message}",
            inputs: { message },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((w) => w.chat.delete({ channel: at.channel, ts: at.id }));
            },
        },
        {
            id: "schedule-message",
            name: "Schedule Message",
            category: "Messages",
            icon: "schedule_send",
            description: "Slack sends it at the time, even while Paperboard is off: at most 120 days ahead. Gives its scheduled ID",
            text: "Send {text} to {channel} at {at}",
            inputs: { text, channel, at: { type: "timestamp", name: "Time" } },
            output: "text",
            outputName: "Scheduled Message ID",
            run: async (i) => {
                const scheduled = await call((w) => w.chat.scheduleMessage({ channel: channelId(i.channel), text: i.text, post_at: Math.floor(Number(i.at) / 1000) }));
                if (!scheduled.scheduled_message_id) throw new Error("Slack didn't say it scheduled the message");
                return scheduled.scheduled_message_id;
            },
        },
        {
            id: "pin-message",
            name: "Pin Message",
            category: "Messages",
            icon: "push_pin",
            text: "Pin {message}",
            inputs: { message },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((w) => w.pins.add({ channel: at.channel, timestamp: at.id }));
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
                await call((w) => w.pins.remove({ channel: at.channel, timestamp: at.id }));
            },
        },
        // reactions
        {
            id: "add-reaction",
            name: "Add Reaction",
            category: "Reactions",
            icon: "add_reaction",
            text: "React to {message} with {emoji}",
            inputs: { message, emoji },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((w) => w.reactions.add({ channel: at.channel, timestamp: at.id, name: emojiName(i.emoji) }));
            },
        },
        {
            id: "remove-reaction",
            name: "Remove Reaction",
            category: "Reactions",
            icon: "heart_broken",
            description: "The bot's own reaction",
            text: "Remove {emoji} from {message}",
            inputs: { emoji, message },
            run: async (i) => {
                const at = messageRef(i.message);
                await call((w) => w.reactions.remove({ channel: at.channel, timestamp: at.id, name: emojiName(i.emoji) }));
            },
        },
        // interactions
        {
            id: "respond-to-interaction",
            name: "Respond to Interaction",
            category: "Responses",
            icon: "reply",
            description: "Answers a command, button or message shortcut, for 30 minutes after it, at most five times. Replacing edits the message the button was on",
            text: "Respond to {interaction} with {text} and {buttons}, {ephemeral}, {replace}",
            inputs: {
                interaction,
                text,
                buttons,
                ephemeral: { type: "boolean", name: "Visibility", choices: VISIBILITY },
                replace: { type: "boolean", name: "Replace", choices: [choice("as a new message", false), choice("replacing the original", true)] },
            },
            run: (i) =>
                bot.respond(String(i.interaction), { ...messageBody(i.text, i.buttons), response_type: i.ephemeral ? "ephemeral" : "in_channel", replace_original: i.replace }),
        },
        {
            id: "open-modal",
            name: "Open Modal",
            category: "Modals",
            icon: "dynamic_form",
            description: `Opens a form for whoever used a command, button or shortcut, within 3 seconds of it. Up to ${SLACK_MODAL_FIELDS} text fields; the answer starts When a Modal Is Submitted`,
            text: "Open modal {title} with callback ID {callback-id} and {fields} for {interaction}",
            inputs: {
                title: { type: "text", name: "Title", maxLength: 24 },
                "callback-id": { type: "text", name: "Callback ID", maxLength: 255 },
                fields: { type: "list<slack-text-field>", name: "Text Fields" },
                interaction,
            },
            run: async (i) => {
                const fields = (Array.isArray(i.fields) ? i.fields : []) as SlackTextField[];
                if (!fields.length || fields.length > SLACK_MODAL_FIELDS) throw new Error(`A modal has 1 to ${SLACK_MODAL_FIELDS} text fields, not ${fields.length}`);
                if (fields.some((f) => f?.kind !== "slack-text-field")) throw new Error("Text Fields only takes Slack's Text Field");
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
            name: "Create Channel",
            category: "Channels",
            icon: "add_comment",
            description: "Lowercase letters, numbers, hyphens and underscores, at most 80",
            text: "Create {kind} channel {name}",
            inputs: { kind: { type: "boolean", name: "Kind", choices: [choice("a public", false), choice("a private", true)] }, name: { type: "text", name: "Name", maxLength: 80 } },
            output: "slack-channel",
            run: async (i) => {
                const made = await call((w) => w.conversations.create({ name: i.name, is_private: i.kind }));
                if (!made.channel?.id) throw new Error("Slack didn't say which channel it made");
                return made.channel.id;
            },
        },
        {
            id: "archive-channel",
            name: "Archive Channel",
            category: "Channels",
            icon: "archive",
            text: "Archive {channel}",
            inputs: { channel },
            run: async (i) => {
                await call((w) => w.conversations.archive({ channel: channelId(i.channel) }));
            },
        },
        {
            id: "invite-to-channel",
            name: "Invite to Channel",
            category: "Channels",
            icon: "person_add",
            description: "The bot must be in the channel",
            text: "Invite {user} to {channel}",
            inputs: { user, channel },
            run: async (i) => {
                await call((w) => w.conversations.invite({ channel: channelId(i.channel), users: slackUserId(i.user) }));
            },
        },
        {
            id: "remove-from-channel",
            name: "Remove from Channel",
            category: "Channels",
            icon: "person_remove",
            text: "Remove {user} from {channel}",
            inputs: { user, channel },
            run: async (i) => {
                await call((w) => w.conversations.kick({ channel: channelId(i.channel), user: slackUserId(i.user) }));
            },
        },
        {
            id: "set-channel-topic",
            name: "Set Channel Topic",
            category: "Channels",
            icon: "subject",
            description: "An empty topic clears it",
            text: "Set the topic of {channel} to {topic}",
            inputs: { channel, topic: { type: "text", name: "Topic", optional: true, maxLength: 250 } },
            run: async (i) => {
                await call((w) => w.conversations.setTopic({ channel: channelId(i.channel), topic: i.topic ?? "" }));
            },
        },
        {
            id: "set-channel-purpose",
            name: "Set Channel Description",
            category: "Channels",
            icon: "description",
            description: "Slack calls it the channel's purpose. An empty one clears it",
            text: "Set the description of {channel} to {purpose}",
            inputs: { channel, purpose: { type: "text", name: "Description", optional: true, maxLength: 250 } },
            run: async (i) => {
                await call((w) => w.conversations.setPurpose({ channel: channelId(i.channel), purpose: i.purpose ?? "" }));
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
        { id: "status", name: "Status", category: "Bot", icon: "radio_button_checked", description: "online, connecting, offline or turned off", type: "text", changes: true, read: () => bot.status() },
        { id: "uptime", name: "Uptime", category: "Bot", icon: "timer", description: "How long the bot has been online; 0 while it's offline", type: "duration", read: () => bot.uptime() },
        { id: "workspace", name: "Workspace Name", category: "Bot", icon: "workspaces", description: "The Slack workspace the bot is in", type: "text", read: () => bot.workspace() },
        {
            id: "commands-last-day",
            name: "Slash Commands Used Today",
            category: "Slash Commands",
            icon: "bar_chart",
            description: "Slash commands used in the last 24 hours. Counted since Bot Creator started, so it starts again from 0 after a restart",
            type: "number",
            read: () => bot.activity().total,
        },
        {
            id: "command-uses",
            name: "Times a Slash Command Was Used",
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
            name: "When a Slash Command Was Last Used",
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
        // builders: they never reach Slack until a message or modal carries them
        {
            id: "create-button",
            name: "Button",
            category: "Buttons & Menus",
            icon: "smart_button",
            description: "A button under a message. A click starts When a Button Is Used with its Action ID; a link button opens its link too",
            text: "{style} button {label} with action ID {action-id}, link {url}",
            inputs: {
                style: { type: "text", name: "Style", choices: [choice("Default", "default"), choice("Primary", "primary"), choice("Danger", "danger")] },
                label: { type: "text", name: "Label", maxLength: 75 },
                "action-id": { type: "text", name: "Action ID", maxLength: 255 },
                url: { type: "url", name: "Link", optional: true },
            },
            type: "slack-button",
            read: (i): SlackButton => {
                const label = String(i.label ?? "").trim();
                if (!label) throw new Error("A button needs a label");
                const action = String(i["action-id"] ?? "").trim();
                if (!action) throw new Error(`The button "${label}" needs an Action ID`);
                const url = typeof i.url === "string" && i.url.trim() ? i.url.trim() : undefined;
                if (url && !/^https?:\/\//i.test(url)) throw new Error(`"${url}" isn't a link a Slack button can open: it starts with https:// or http://`);
                if (i.style !== "default" && i.style !== "primary" && i.style !== "danger") throw new Error(`"${String(i.style)}" isn't a button style: default, primary or danger`);
                return {
                    kind: "slack-button",
                    element: { type: "button", text: { type: "plain_text", text: label }, action_id: action, ...(url ? { url } : {}), ...(i.style === "default" ? {} : { style: i.style }) },
                };
            },
        },
        {
            id: "create-text-field",
            name: "Text Field",
            category: "Modals",
            icon: "text_fields",
            description: `A question for Open Modal. Answers arrive in order as Answer to Field 1 to Answer to Field ${SLACK_MODAL_FIELDS} of When a Modal Is Submitted`,
            text: "{style} text field {label}, hint {hint}, {required}",
            inputs: {
                style: { type: "boolean", name: "Style", choices: [choice("One-line", false), choice("Paragraph", true)] },
                label: { type: "text", name: "Label", maxLength: 2000 },
                hint: { type: "text", name: "Hint", optional: true, maxLength: 150 },
                required: { type: "boolean", name: "Required", choices: [choice("required", true), choice("optional", false)] },
            },
            type: "slack-text-field",
            read: (i): SlackTextField => {
                const label = String(i.label ?? "").trim();
                if (!label) throw new Error("A text field needs a label");
                return { kind: "slack-text-field", label, ...(typeof i.hint === "string" && i.hint.trim() ? { hint: i.hint.trim() } : {}), multiline: Boolean(i.style), required: Boolean(i.required) };
            },
        },
    ];
    return { commands, values, events: staticEvents };
}

/** Tells Blocks when the bot's status changed, each time the session says something did: call the result then. */
export function slackValueChanges(blocks: BlocksProjectHandle, bot: SlackBlocksHost, noteProblem: (text: string) => void): () => void {
    let last = bot.status();
    return () => {
        const next = bot.status();
        if (next === last) return;
        last = next;
        blocks.changed("status").catch((err) => noteProblem(`The change to status did not reach Blocks: ${errorMessage(err)}`));
    };
}
