// One Telegram bot's live session: its Bot API client, the long poll that
// brings its updates, connection truth, button presses waiting for an
// answer, recent messages and command sync. Like a Discord session, every
// bot has its own and shares nothing with another but the code.
//
// The poll is the session's own rather than grammY's bot.start(): grammY
// retries a failed poll quietly, so a bot whose network is gone would look
// online. Here a failed poll marks the bot offline with why, the next good
// one marks it live, and a token refused or polled by another program ends
// the session with that sentence.
import { t } from "../lang";
import type { Api } from "grammy";
import type { ChatFullInfo, Message, Update } from "grammy/types";
import type { BlockEventDefinition, BlockSet, BlocksProjectHandle } from "@mileniumhq/paperapi";
import { errorMessage, SerialQueue } from "@mileniumhq/paperapi";
import type { BotBlocksContext, BotIdentity, BotSession, BotWidgetStatus, ConnectionStatus, FiredEvent, Health, RecentMessage, SessionHost } from "../session";
import { CommandActivityRecorder, CommandUseCounter } from "../commandActivity";
import { commandEventId } from "../blocks/events";
import { appendCapped, INTERACTION_TTL_MS, latency, liveCount, PENDING_INTERACTION_CAP, RECENT_MESSAGE_CAP, type GuildSummary, type SlashCommandDefinition } from "../types";
import { CALL_TIMEOUT_SECONDS, fatalReason, loadGrammy, POLL_SECONDS, telegramApiRoot, telegramCall, telegramError, tokenApi, withoutToken } from "./api";
import { fullName, ref, type TelegramMessageRef } from "./blockTypes";
import { blockEvent, commandEvent, eventName } from "./events";
import { telegramBlocks, telegramValueChanges, type TelegramBlocksHost } from "./blocks";

/** what the bot asks Telegram for: chat_member, message_reaction and the like only come when named */
export const ALLOWED_UPDATES = ["message", "edited_message", "callback_query", "poll_answer", "my_chat_member", "chat_join_request", "message_reaction"] as const;
/** a failed poll is tried again after 1 s, doubling to this */
const MAX_RETRY_MS = 30_000;
/** a press no flow answered is answered for it after this, so the button stops spinning */
export const AUTO_ANSWER_DELAY_MS = 2_500;
/** chats and polls the session remembers, so dropdowns and poll answers can name them */
const KNOWN_CHAT_CAP = 500;
const KNOWN_POLL_CAP = 500;
/** the panel never draws a picture bigger, and Telegram's sizes go up to 640 */
const AVATAR_SIZE = 128;
const AVATAR_MAX_BYTES = 1024 * 1024;

// a service message says something happened in the chat; nobody wrote it
const SERVICE_KEYS = [
    "new_chat_members", "left_chat_member", "new_chat_title", "new_chat_photo", "delete_chat_photo", "group_chat_created",
    "supergroup_chat_created", "channel_chat_created", "migrate_to_chat_id", "migrate_from_chat_id", "pinned_message",
    "forum_topic_created", "forum_topic_edited", "forum_topic_closed", "forum_topic_reopened", "general_forum_topic_hidden",
    "general_forum_topic_unhidden", "video_chat_started", "video_chat_ended", "video_chat_scheduled", "video_chat_participants_invited",
    "message_auto_delete_timer_changed", "users_shared", "chat_shared", "write_access_allowed", "boost_added", "chat_background_set",
];

/** the bot as getMe says: every bot has a username, which its links and commands use, and the name BotFather gave it */
interface BotUser {
    id: number;
    username: string;
    name: string;
}
// grammY names the AbortSignal of its Node build's polyfill; the runtime's own is the same thing
type ApiSignal = Parameters<Api["getUpdates"]>[1];

// timers must not keep the host process alive on their own
function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
    (timer as unknown as { unref?: () => void }).unref?.();
}

/** Waits `ms`, or less when `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", done);
            resolve();
        };
        const timer = setTimeout(done, ms);
        unrefTimer(timer);
        signal.addEventListener("abort", done, { once: true });
    });
}

interface PendingPress {
    answered: boolean;
    answerTimer: ReturnType<typeof setTimeout>;
    dropTimer: ReturnType<typeof setTimeout>;
}

export class TelegramSession implements BotSession {
    readonly platform = "telegram";
    readonly activity = new CommandActivityRecorder();
    readonly commandUses = new CommandUseCounter();
    commands: SlashCommandDefinition[] = [];
    retrying = false;

    // only the newest start() may write session state; a losing attempt's
    // outcome never overwrites the winner's
    private connectSequence = 0;
    private connectionStatus: ConnectionStatus = { connected: false };
    private loggingIn = false;
    private api: Api | null = null;
    private me: BotUser | null = null;
    private avatar = "";
    // aborts the live poll's request and its retry wait
    private poller: AbortController | null = null;
    // the next update to ask for; Telegram forgets every update before it
    private offset = 0;
    private recentMessages: RecentMessage[] = [];
    private readonly presses = new Map<string, PendingPress>();
    private readonly chats = new Map<string, { id: string; name: string }>();
    private readonly polls = new Map<string, { poll: TelegramMessageRef; answers: string[] }>();
    private sessionStartedAt: number | null = null;
    private commandsReceived = 0;
    private updatesReceived = 0;
    private commandSyncError: string | null = null;
    // the last Bot API round trip that didn't wait for updates on purpose
    private ping = -1;
    // a later sync lands after an earlier one
    private readonly syncs = new SerialQueue();

    constructor(
        readonly id: string,
        private readonly host: SessionHost,
    ) {}

    status(): ConnectionStatus {
        return { ...this.connectionStatus };
    }

    connecting(): boolean {
        return this.loggingIn;
    }

    connected(): boolean {
        return this.api !== null && this.connectionStatus.connected;
    }

    noteProblem(raw: string): void {
        // a flow's error can quote a Bot API address, and every one carries the token
        const text = withoutToken(raw);
        console.error(`[BotCreator] ${this.id}: ${text}`);
        this.host.problem(text);
    }

    fail(message: string): void {
        this.connectionStatus = { connected: false, error: message };
        this.host.changed();
    }

    /** The live Bot API client, or why there is none. */
    requireApi(): Api {
        if (!this.api) throw new Error(t("discord.errors.thisBotIsNotConnected"));
        return this.api;
    }

    // ---------------------------------------------------------------------
    // reads
    // ---------------------------------------------------------------------

    identity(): BotIdentity | null {
        return this.me && this.api ? { id: String(this.me.id), name: this.me.name, avatar: this.avatar } : null;
    }

    /** Telegram's Bot API can't list the chats a bot is in. */
    places(): GuildSummary[] {
        return [];
    }

    /** The chats the bot heard from since it started, newest last: the closest Telegram has to a list. */
    knownChats(): { id: string; name: string }[] {
        return this.connected() ? [...this.chats.values()] : [];
    }

    getChat(chat: string): Promise<ChatFullInfo> {
        const api = this.requireApi();
        return telegramCall(() => api.getChat(chat));
    }

    memberCount(chat: string): Promise<number> {
        const api = this.requireApi();
        return telegramCall(() => api.getChatMemberCount(chat));
    }

    info() {
        return {
            name: this.me?.name ?? t("telegram.session.defaultName"),
            avatar: this.avatar,
            tag: this.me ? `@${this.me.username}` : "",
            guildCount: 0,
            applicationId: this.me ? String(this.me.id) : "",
            connected: this.connected(),
            lastError: this.connectionStatus.error ?? null,
            recentMessages: [...this.recentMessages],
        };
    }

    health(): Health {
        return {
            connected: this.connected(),
            lastError: this.connectionStatus.error ?? null,
            uptimeMs: this.connected() && this.sessionStartedAt ? Math.max(0, Date.now() - this.sessionStartedAt) : 0,
            commandsReceived: this.commandsReceived,
            details: [
                { icon: "speed", label: t("session.latency"), value: latency(this.connected() ? this.ping : -1) },
                { icon: "forum", label: t("telegram.session.chats"), value: liveCount(this.connected(), this.chats.size) },
                { icon: "inbox", label: t("telegram.session.updates"), value: String(this.updatesReceived) },
                { icon: "pending", label: t("telegram.session.unansweredPresses"), value: String([...this.presses.values()].filter((p) => !p.answered).length) },
            ],
        };
    }

    widgetStatus(configured: boolean, saved: { name: string; avatar: string }): Omit<BotWidgetStatus, "platform"> {
        return {
            configured,
            connected: this.connected(),
            lastError: this.connectionStatus.error ?? null,
            name: this.me?.name || saved.name,
            avatar: this.avatar || saved.avatar,
            guildCount: 0,
        };
    }

    async checkCredential(token: string): Promise<string> {
        const api = await tokenApi(token);
        const me = await telegramCall(() => api.getMe());
        return String(me.id);
    }

    async send(chat: string, content: string): Promise<string> {
        const api = this.requireApi();
        const sent = await telegramCall(() => api.sendMessage(chat, content));
        return String(sent.message_id);
    }

    // ---------------------------------------------------------------------
    // button presses
    // ---------------------------------------------------------------------

    private dropPress(id: string): void {
        const press = this.presses.get(id);
        if (!press) return;
        clearTimeout(press.answerTimer);
        clearTimeout(press.dropTimer);
        this.presses.delete(id);
    }

    /** Keeps a press for a flow to answer, and answers it for the flow if none did after AUTO_ANSWER_DELAY_MS. */
    private rememberPress(api: Api, id: string): void {
        this.dropPress(id);
        if (this.presses.size >= PENDING_INTERACTION_CAP) {
            const oldest = this.presses.keys().next().value;
            if (oldest !== undefined) this.dropPress(oldest);
        }
        const press: PendingPress = {
            answered: false,
            answerTimer: setTimeout(() => {
                if (press.answered) return;
                press.answered = true;
                api.answerCallbackQuery(id).catch((err: unknown) =>
                    this.noteProblem(t("telegram.errors.aButtonPressNoFlow", { error: telegramError(err) })),
                );
            }, AUTO_ANSWER_DELAY_MS),
            dropTimer: setTimeout(() => this.dropPress(id), INTERACTION_TTL_MS),
        };
        unrefTimer(press.answerTimer);
        unrefTimer(press.dropTimer);
        this.presses.set(id, press);
    }

    /** Answers a press with a note, or an alert the person closes. A press is answered once. */
    async answerPress(id: string, text: string | undefined, alert: boolean): Promise<void> {
        const api = this.requireApi();
        const press = this.presses.get(id);
        if (!press) throw new Error(t("telegram.errors.buttonPressIsntWaitingFor", { id }));
        if (press.answered) {
            throw new Error(t("telegram.errors.buttonPressWasAlreadyAnswered", { id, seconds: AUTO_ANSWER_DELAY_MS / 1000 }));
        }
        press.answered = true;
        clearTimeout(press.answerTimer);
        await telegramCall(() => api.answerCallbackQuery(id, { ...(text ? { text } : {}), show_alert: alert }));
    }

    /** A poll the bot sent, so its answers can name it and their text. */
    rememberPoll(pollId: string, poll: TelegramMessageRef, answers: string[]): void {
        this.polls.delete(pollId);
        this.polls.set(pollId, { poll, answers });
        if (this.polls.size > KNOWN_POLL_CAP) this.polls.delete(this.polls.keys().next().value!);
    }

    private noteChat(chat: { id: number; type: string; title?: string; first_name?: string; last_name?: string; username?: string }): void {
        const id = String(chat.id);
        const name = fullName(chat) || (chat.username ? `@${chat.username}` : id);
        this.chats.delete(id);
        this.chats.set(id, { id, name: chat.type === "private" ? `${name} (private)` : name });
        if (this.chats.size > KNOWN_CHAT_CAP) this.chats.delete(this.chats.keys().next().value!);
    }

    // ---------------------------------------------------------------------
    // Blocks
    // ---------------------------------------------------------------------

    private blocksHost(context: BotBlocksContext): TelegramBlocksHost {
        return {
            api: () => this.requireApi(),
            username: () => {
                if (!this.me) throw new Error(t("telegram.errors.thisBotsTelegramUsernameIsnt"));
                return this.me.username;
            },
            status: context.status,
            uptime: () => this.health().uptimeMs,
            commands: context.commands,
            activity: () => this.activity.snapshot(),
            commandUses: (command) => this.commandUses.get(command),
            answerPress: (id, text, alert) => this.answerPress(id, text, alert),
            rememberPoll: (pollId, poll, answers) => this.rememberPoll(pollId, poll, answers),
        };
    }

    blocks(context: BotBlocksContext): BlockSet {
        return telegramBlocks(this.blocksHost(context));
    }

    commandEvent(command: SlashCommandDefinition): BlockEventDefinition {
        return commandEvent(command);
    }

    blockEvent(trigger: string, output: unknown): FiredEvent {
        return blockEvent(trigger, output, this.commands);
    }

    eventName(id: string): string {
        return eventName(id, this.commands);
    }

    valueChanges(project: BlocksProjectHandle, context: BotBlocksContext): () => void {
        return telegramValueChanges(project, this.blocksHost(context), (text) => this.noteProblem(text));
    }

    // ---------------------------------------------------------------------
    // lifecycle
    // ---------------------------------------------------------------------

    async stop(): Promise<void> {
        // a stop supersedes any login still in flight
        this.connectSequence++;
        await this.release();
    }

    // Lets go of the client, leaving `error` as why it isn't running. Every
    // write happens before anything is awaited: a newer attempt may own the
    // session by then.
    private async release(error?: string): Promise<void> {
        this.api = null;
        this.me = null;
        this.loggingIn = false;
        this.poller?.abort();
        this.poller = null;
        for (const id of [...this.presses.keys()]) this.dropPress(id);
        this.sessionStartedAt = null;
        this.commandSyncError = null;
        this.ping = -1;
        this.connectionStatus = error ? { connected: false, error } : { connected: false };
        this.host.changed();
    }

    async start(token: string): Promise<void> {
        if (!token) throw new Error(t("discord.errors.noBotTokenIsStored"));
        const attempt = ++this.connectSequence;
        await this.release();
        const { Api } = await this.loadLibrary(attempt);
        let apiRoot: string;
        try {
            apiRoot = await telegramApiRoot();
        } catch (err) {
            return this.loginFailed(attempt, t("telegram.session.addressUnreadable", { error: errorMessage(err) }), err);
        }
        if (attempt !== this.connectSequence) {
            console.warn("[BotCreator] superseded Telegram connect attempt discarded before login");
            return;
        }
        this.recentMessages = [];
        this.commandsReceived = 0;
        this.updatesReceived = 0;
        this.chats.clear();
        this.offset = 0;

        let api: Api;
        try {
            api = new Api(token, { apiRoot, timeoutSeconds: CALL_TIMEOUT_SECONDS });
        } catch (err) {
            // a token grammY won't take
            return this.loginFailed(attempt, telegramError(err), err);
        }
        // each call's round trip, but a poll's: it waits for updates on purpose
        api.config.use(async (prev, method, payload, signal) => {
            const started = Date.now();
            const result = await prev(method, payload, signal);
            const polled = method === "getUpdates" && (payload as { timeout?: number } | undefined)?.timeout !== 0;
            if (!polled && this.api === api) this.ping = Date.now() - started;
            return result;
        });
        this.api = api;
        this.connectionStatus = { connected: false };
        this.loggingIn = true;
        this.host.changed();

        let me: BotUser;
        try {
            try {
                const user = await api.getMe();
                if (!user.username) throw new Error(t("telegram.errors.telegramDidntSayTheBots"));
                me = { id: user.id, username: user.username, name: fullName(user) || user.username };
                // a newer start's poll would be ended by this attempt's
                if (this.api !== api) throw new Error("a newer start or a stop took over");
                // the first poll, at once: another program polling the same
                // token makes Telegram refuse it, which fails the login. It
                // asks for the newest update only, and the poll after skips
                // it: like Discord, a bot hears what happens while it runs,
                // not yesterday's commands and button presses
                const latest = await api.getUpdates({ offset: -1, limit: 1, timeout: 0, allowed_updates: [...ALLOWED_UPDATES] });
                if (latest[0]) this.offset = latest[0].update_id + 1;
            } finally {
                if (attempt === this.connectSequence) this.loggingIn = false;
            }
        } catch (err) {
            if (this.api !== api) {
                console.warn("[BotCreator] superseded Telegram connect attempt ended:", telegramError(err));
                return;
            }
            this.api = null;
            return this.loginFailed(attempt, telegramError(err), err);
        }
        if (this.api !== api) {
            console.warn("[BotCreator] superseded Telegram connect attempt discarded before its picture");
            return;
        }
        const avatar = await this.loadAvatar(api, apiRoot, token, me.id);
        if (this.api !== api) {
            console.warn("[BotCreator] superseded Telegram connect attempt discarded");
            return;
        }
        this.me = me;
        this.avatar = avatar;
        this.connectionStatus = { connected: true };
        this.sessionStartedAt = Date.now();
        this.host.changed();
        this.emit("on-bot-ready", { username: me.username });
        this.poll(api).catch((err: unknown) => this.noteProblem(t("telegram.errors.itsPollForTelegramUpdates", { error: telegramError(err) })));
        // command registration must not fail the login: a connected bot
        // whose commands aren't on Telegram yet is a sync problem
        await this.syncCommands();
    }

    /** `cause`: what failed, kept so the service can tell a network that dropped from a refusal */
    private loginFailed(attempt: number, message: string, cause?: unknown): never {
        if (attempt === this.connectSequence) {
            console.error("[BotCreator] Telegram login failed:", message);
            this.connectionStatus = { connected: false, error: message };
            this.host.changed();
            if (!this.retrying) this.emit("on-connection-error", { error: message });
        }
        throw new Error(t("telegram.errors.telegramLoginFailed", { message }), { cause });
    }

    // a library that will not load is a failed connection like any other
    private async loadLibrary(attempt: number): Promise<Awaited<ReturnType<typeof loadGrammy>>> {
        try {
            return await loadGrammy();
        } catch (err) {
            const message = t("telegram.session.libraryUnloadable", { error: errorMessage(err) });
            console.error("[BotCreator]", message);
            if (attempt === this.connectSequence) {
                this.connectionStatus = { connected: false, error: message };
                this.host.changed();
            }
            throw new Error(message);
        }
    }

    /** The bot's profile picture as a data: address: its file's address carries the token, so no page may load it. */
    private async loadAvatar(api: Api, apiRoot: string, token: string, botId: number): Promise<string> {
        try {
            const photos = await api.getUserProfilePhotos(botId, { limit: 1 });
            const sizes = photos.photos[0];
            if (!sizes?.length) return "";
            const size = sizes.find((s) => s.width >= AVATAR_SIZE) ?? sizes[sizes.length - 1]!;
            const file = await api.getFile(size.file_id);
            if (!file.file_path) throw new Error(t("telegram.errors.telegramDidntSayWhereThe"));
            const response = await fetch(`${apiRoot}/file/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(10_000) });
            if (!response.ok) throw new Error(t("telegram.errors.telegramAnswered", { status: String(response.status) }));
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (bytes.length > AVATAR_MAX_BYTES) throw new Error(t("telegram.errors.itIsBiggerThan1"));
            const type = response.headers.get("content-type") ?? "";
            return `data:${type.startsWith("image/") ? type : "image/jpeg"};base64,${Buffer.from(bytes).toString("base64")}`;
        } catch (err) {
            if (this.api === api) this.noteProblem(t("telegram.errors.itsProfilePictureCouldntBe", { error: telegramError(err) }));
            return "";
        }
    }

    /** Asks Telegram for updates until the session ends; a failed poll marks the bot offline until one works. */
    private async poll(api: Api): Promise<void> {
        const controller = new AbortController();
        this.poller = controller;
        let failures = 0;
        while (this.api === api) {
            let updates: Update[];
            try {
                updates = await api.getUpdates({ offset: this.offset, timeout: POLL_SECONDS }, controller.signal as ApiSignal);
            } catch (err) {
                if (this.api !== api) return;
                const fatal = fatalReason(err);
                if (fatal) {
                    console.error(`[BotCreator] ${this.id}: ${fatal}`);
                    await this.release(fatal);
                    this.emit("on-connection-error", { error: fatal });
                    return;
                }
                failures++;
                if (failures === 1) {
                    const message = telegramError(err);
                    console.error(`[BotCreator] ${this.id}: polling Telegram failed:`, message);
                    this.connectionStatus = { connected: false, error: message };
                    this.host.changed();
                    this.emit("on-connection-error", { error: message });
                }
                await pause(Math.min(MAX_RETRY_MS, 1000 * 2 ** (failures - 1)), controller.signal);
                continue;
            }
            if (this.api !== api) return;
            if (failures) {
                failures = 0;
                this.connectionStatus = { connected: true };
                this.host.changed();
            }
            this.handle(api, updates);
        }
    }

    private handle(api: Api, updates: Update[]): void {
        for (const update of updates) {
            this.offset = Math.max(this.offset, update.update_id + 1);
            this.updatesReceived++;
            try {
                this.route(api, update);
            } catch (err) {
                this.noteProblem(t("telegram.errors.anUpdateFromTelegramCouldnt", { error: telegramError(err) }));
            }
        }
    }

    private emit(trigger: string, output: unknown): void {
        try {
            this.host.emit(trigger, output);
        } catch (err) {
            // a Blocks trigger lost must not stop the update it came from
            this.noteProblem(t("discord.errors.itsEventDidntReachBlocks", { trigger, error: errorMessage(err) }));
        }
    }

    // ---------------------------------------------------------------------
    // updates
    // ---------------------------------------------------------------------

    private route(api: Api, update: Update): void {
        if (update.message) this.onMessage(update.message, "message-received");
        else if (update.edited_message) this.onMessage(update.edited_message, "message-edited");
        else if (update.callback_query) {
            const press = update.callback_query;
            this.rememberPress(api, press.id);
            const message = press.message;
            if (message) this.noteChat(message.chat);
            this.emit("button-pressed", {
                "button-id": press.data ?? "",
                press: press.id,
                user: String(press.from.id),
                chat: message ? String(message.chat.id) : null,
                message: message ? { id: String(message.message_id), chat: String(message.chat.id) } : null,
            });
        } else if (update.poll_answer) {
            const answer = update.poll_answer;
            // an anonymous admin answers as the chat: there's no one to name
            if (!answer.user) return;
            const known = this.polls.get(answer.poll_id);
            this.emit("poll-answered", {
                user: String(answer.user.id),
                poll: known?.poll ?? null,
                choices: answer.option_ids.map((i) => i + 1),
                answers: known ? answer.option_ids.map((i) => known.answers[i] ?? "") : [],
            });
        } else if (update.chat_join_request) {
            const request = update.chat_join_request;
            this.noteChat(request.chat);
            this.emit("join-requested", { user: String(request.from.id), chat: String(request.chat.id), bio: request.bio || null });
        } else if (update.message_reaction) {
            const reaction = update.message_reaction;
            if (!reaction.user) return;
            this.noteChat(reaction.chat);
            const emoji = (r: (typeof reaction.new_reaction)[number]) => (r.type === "emoji" ? r.emoji : r.type === "custom_emoji" ? r.custom_emoji_id : "⭐");
            const before = reaction.old_reaction.map(emoji);
            const after = reaction.new_reaction.map(emoji);
            const base = { user: String(reaction.user.id), message: { id: String(reaction.message_id), chat: String(reaction.chat.id) }, chat: String(reaction.chat.id) };
            for (const e of after.filter((e) => !before.includes(e))) this.emit("reaction-added", { emoji: e, ...base });
            for (const e of before.filter((e) => !after.includes(e))) this.emit("reaction-removed", { emoji: e, ...base });
        } else if (update.my_chat_member) {
            const change = update.my_chat_member;
            const inside = (status: string) => status === "member" || status === "administrator" || status === "creator" || status === "restricted";
            const was = inside(change.old_chat_member.status);
            const is = inside(change.new_chat_member.status);
            const payload = { chat: String(change.chat.id), by: String(change.from.id) };
            if (!was && is) {
                this.noteChat(change.chat);
                this.emit("bot-added", payload);
            } else if (was && !is) {
                this.chats.delete(String(change.chat.id));
                this.emit("bot-removed", payload);
            }
        }
    }

    private onMessage(message: Message, event: "message-received" | "message-edited"): void {
        this.noteChat(message.chat);
        const chat = String(message.chat.id);
        const at = ref(message);
        if (message.new_chat_members) {
            for (const member of message.new_chat_members) {
                if (member.id !== this.me?.id) this.emit("member-joined", { user: String(member.id), chat });
            }
        }
        if (message.left_chat_member && message.left_chat_member.id !== this.me?.id) {
            this.emit("member-left", { user: String(message.left_chat_member.id), chat });
        }
        if (SERVICE_KEYS.some((key) => key in message)) return;
        // a message without a person (a channel's post) or from a bot isn't heard
        const from = message.from;
        if (!from || from.is_bot) return;
        const user = String(from.id);

        const text = message.text ?? message.caption ?? null;
        const recent: RecentMessage = {
            content: text ?? "",
            author: from.username ? `@${from.username}` : fullName(from),
            authorId: user,
            channelId: chat,
            guildId: null,
            messageId: at.id,
        };
        if (event === "message-received") {
            this.recentMessages = appendCapped(this.recentMessages, recent, RECENT_MESSAGE_CAP);
            this.host.heard(recent);
        }
        this.emit(event, {
            message: at,
            text,
            author: user,
            chat,
            "replying-to": message.reply_to_message ? ref(message.reply_to_message) : null,
            // a forum topic's messages carry its id; a reply elsewhere carries one too, which isn't a topic
            topic: message.is_topic_message && message.message_thread_id !== undefined ? message.message_thread_id : null,
        });
        if (event === "message-received" && message.text) this.onCommand(message, message.text);
    }

    /** "/name@bot arguments": a saved command fires its event, /start fires When Someone Starts the Bot. */
    private onCommand(message: Message, text: string): void {
        const command = /^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(text);
        if (!command || !message.from) return;
        const [, rawName, addressee, rest] = command;
        // in a group, "/help@otherbot" is for the other bot
        if (addressee && addressee.toLowerCase() !== this.me?.username.toLowerCase()) return;
        const name = rawName!.toLowerCase();
        const args = (rest ?? "").trim();
        const base = { user: String(message.from.id), chat: String(message.chat.id) };
        if (name === "start") this.emit("bot-started", { ...base, payload: args || null });
        const saved = this.commands.find((c) => c.name === name);
        if (!saved) return;
        this.commandsReceived++;
        this.activity.record();
        this.commandUses.record(saved);
        this.emit(commandEventId(saved), { ...base, message: ref(message), arguments: args });
    }

    // ---------------------------------------------------------------------
    // commands
    // ---------------------------------------------------------------------

    syncError(): string | null {
        return this.commandSyncError;
    }

    private noteSync(error: string | null): void {
        if (error) console.error("[BotCreator] Telegram command sync failed:", error);
        if (error === this.commandSyncError) return;
        this.commandSyncError = error;
        this.host.changed();
    }

    /** Sets the bot's command menu in Telegram to the saved commands; Telegram commands have one scope, so there is nothing else to clear. */
    syncCommands(): Promise<{ registered: boolean; syncError: string | null }> {
        return this.syncs.run(async () => {
            const api = this.api;
            if (!api || !this.connectionStatus.connected) return { registered: false, syncError: null };
            const commands = this.commands.map((c) => ({ command: c.name, description: c.description }));
            let error: string | null = null;
            try {
                if (commands.length) await api.setMyCommands(commands);
                else await api.deleteMyCommands();
            } catch (err) {
                error = telegramError(err);
            }
            if (this.api === api) this.noteSync(error);
            return { registered: error === null, syncError: error };
        });
    }

    /** Empties the bot's command menu with its token alone, so a bot that is off is cleared too. */
    async clearCommands(token: string): Promise<void> {
        const api = await tokenApi(token);
        await telegramCall(() => api.deleteMyCommands());
    }
}
