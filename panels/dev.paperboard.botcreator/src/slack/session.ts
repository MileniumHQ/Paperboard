// One Slack bot's live session: its Web API client, its Socket Mode
// connection, connection truth, interactions kept for answering, recent
// messages and the channels it is in. Like a Discord session, every bot has
// its own and shares nothing with another but the code.
//
// Socket Mode's own reconnect is off: it retries a refused app token in a
// listener nobody can catch, and says nothing of a drop. Here a drop marks
// the bot offline with why, the session reconnects, the connection's hello
// marks it live, and a token Slack refuses ends the session with that sentence.
import { t } from "../lang";
import type { SocketModeClient } from "@slack/socket-mode";
import type { ConversationsInfoResponse, UsersInfoResponse, WebClient } from "@slack/web-api";
import type { BlockEventDefinition, BlockSet, BlocksProjectHandle } from "@mileniumhq/paperapi";
import { errorMessage } from "@mileniumhq/paperapi";
import type { BotBlocksContext, BotIdentity, BotSession, BotWidgetStatus, ConnectionStatus, FiredEvent, Health, RecentMessage, SessionHost } from "../session";
import { CommandActivityRecorder, CommandUseCounter } from "../commandActivity";
import { commandEventId } from "../blocks/events";
import { readSlackCredential, slackAppId } from "../platforms";
import { appendCapped, liveCount, PENDING_INTERACTION_CAP, RECENT_MESSAGE_CAP, type GuildSummary, type SlashCommandDefinition } from "../types";
import { fatalSlackReason, loadSlack, slackApiUrl, slackCall, slackError, slackResponseOrigins, slackWeb } from "./api";
import type { SlackMessageRef } from "./blockTypes";
import { slackBlocks, slackValueChanges, type SlackBlocksHost } from "./blocks";
import { SLACK_MODAL_FIELDS, blockEvent, commandEvent, eventName } from "./events";

/** a response_url works for 30 minutes; the interaction is kept that long */
const INTERACTION_TTL_MS = 30 * 60 * 1000;
/** a failed reconnect is tried again after 1 s, doubling to this */
const MAX_RETRY_MS = 30_000;
/** a socket that won't close in this long is let go of anyway */
const DISCONNECT_MS = 5_000;
/** the channels it lists, at most */
const MAX_CHANNELS = 1000;

type Channel = NonNullable<ConversationsInfoResponse["channel"]>;
type User = NonNullable<UsersInfoResponse["user"]>;

/** Who the bot is in Slack, as of its login. */
interface SlackSelf {
    appId: string;
    userId: string;
    name: string;
    /** the @handle people mention it by */
    handle: string;
    avatar: string;
    team: string;
    teamId: string;
}

interface PendingInteraction {
    triggerId: string;
    responseUrl: string | null;
    timer: ReturnType<typeof setTimeout>;
}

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

// Slack's own notices (Slackbot, "You have been removed from #…") aren't a person's
const SLACK_SYSTEM_USERS = new Set(["USLACKBOT", "USLACK"]);
const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

export class SlackSession implements BotSession {
    readonly platform = "slack";
    readonly activity = new CommandActivityRecorder();
    readonly commandUses = new CommandUseCounter();
    commands: SlashCommandDefinition[] = [];
    retrying = false;

    // only the newest start() may write session state; a losing attempt's
    // outcome never overwrites the winner's
    private connectSequence = 0;
    private connectionStatus: ConnectionStatus = { connected: false };
    private loggingIn = false;
    private web: WebClient | null = null;
    private socket: SocketModeClient | null = null;
    private self: SlackSelf | null = null;
    // ends the live session's reconnect waits
    private lifetime: AbortController | null = null;
    private reconnecting = false;
    // Slack asked for a new connection (it does every few hours): the close
    // that follows opens one quietly
    private refreshing = false;
    // the last thing the socket said went wrong, as why it dropped
    private socketError: string | null = null;
    private channels: GuildSummary[] = [];
    // a newer channel listing wins over an older one still on its way
    private channelsRequest = 0;
    private recentMessages: RecentMessage[] = [];
    private readonly pending = new Map<string, PendingInteraction>();
    private sessionStartedAt: number | null = null;
    private commandsReceived = 0;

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
        return this.socket !== null && this.self !== null && this.connectionStatus.connected;
    }

    noteProblem(text: string): void {
        console.error(`[BotCreator] ${this.id}: ${text}`);
        this.host.problem(text);
    }

    fail(message: string): void {
        this.connectionStatus = { connected: false, error: message };
        this.host.changed();
    }

    /** The live Web API client, or why there is none. */
    requireWeb(): WebClient {
        if (!this.web || !this.self) throw new Error(t("discord.errors.thisBotIsNotConnected"));
        return this.web;
    }

    // ---------------------------------------------------------------------
    // reads
    // ---------------------------------------------------------------------

    identity(): BotIdentity | null {
        return this.self ? { id: this.self.appId, name: this.self.name, avatar: this.self.avatar } : null;
    }

    /** The channels the bot is a member of, while it's connected. */
    places(): GuildSummary[] {
        return this.connected() ? this.channels : [];
    }

    async channelInfo(id: string): Promise<Channel> {
        const web = this.requireWeb();
        const found = await slackCall(() => web.conversations.info({ channel: id, include_num_members: true }));
        if (!found.channel?.id) throw new Error(t("slack.errors.slackDidntDescribeChannel", { id }));
        return found.channel;
    }

    async userInfo(id: string): Promise<User> {
        const web = this.requireWeb();
        const found = await slackCall(() => web.users.info({ user: id }));
        if (!found.user) throw new Error(t("slack.errors.slackDidntDescribeUser", { id }));
        return found.user;
    }

    /** A message, read again from its channel's history, or its thread's: a reply isn't in the channel's. */
    async message(at: SlackMessageRef): Promise<{ text?: string; user?: string }> {
        const web = this.requireWeb();
        const found = await slackCall(() => web.conversations.history({ channel: at.channel, latest: at.id, inclusive: true, limit: 1 }));
        const message = found.messages?.find((m) => m.ts === at.id);
        if (message) return message;
        const thread = await slackCall(() => web.conversations.replies({ channel: at.channel, ts: at.id, oldest: at.id, latest: at.id, inclusive: true, limit: 2 }));
        const reply = thread.messages?.find((m) => m.ts === at.id);
        if (!reply) throw new Error(t("slack.errors.slackCantFindMessageIn", { id: at.id, channel: at.channel }));
        return reply;
    }

    async permalink(at: SlackMessageRef): Promise<string> {
        const web = this.requireWeb();
        const found = await slackCall(() => web.chat.getPermalink({ channel: at.channel, message_ts: at.id }));
        if (!found.permalink) throw new Error(t("slack.errors.slackHasNoLinkFor", { id: at.id }));
        return found.permalink;
    }

    info() {
        return {
            name: this.self?.name ?? t("slack.session.defaultName"),
            avatar: this.self?.avatar ?? "",
            tag: this.self ? `@${this.self.handle}` : "",
            guildCount: this.places().length,
            applicationId: this.self?.appId ?? "",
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
            // Socket Mode keeps its heartbeat to itself: no latency to show
            details: [
                { icon: "workspaces", label: t("slack.session.workspace"), value: this.self?.team ?? t("slack.session.notConnected") },
                { icon: "tag", label: t("slack.session.channels"), value: liveCount(this.connected(), this.places().length) },
                { icon: "pending", label: t("session.awaitingReply"), value: String(this.pending.size) },
            ],
        };
    }

    widgetStatus(configured: boolean, saved: { name: string; avatar: string }): Omit<BotWidgetStatus, "platform"> {
        return {
            configured,
            connected: this.connected(),
            lastError: this.connectionStatus.error ?? null,
            name: this.self?.name || saved.name,
            avatar: this.self?.avatar || saved.avatar,
            guildCount: this.places().length,
        };
    }

    /** The app both tokens are for, asked of Slack without touching the live session. */
    async checkCredential(credential: string): Promise<string> {
        const tokens = readSlackCredential(credential);
        const web = await slackWeb(tokens.bot);
        const auth = await slackCall(() => web.auth.test());
        const appId = await this.appOf(web, auth.bot_id, tokens.app);
        // the app-level token opens Socket Mode; asking for an address proves it works
        const app = await slackWeb(tokens.app);
        await slackCall(() => app.apps.connections.open({}));
        return appId;
    }

    /** The app a bot token belongs to, which must be the app-level token's. */
    private async appOf(web: WebClient, botId: string | undefined, appToken: string): Promise<string> {
        if (!botId) throw new Error(t("slack.errors.thatSlackTokenIsntA"));
        const bot = await slackCall(() => web.bots.info({ bot: botId }));
        const appId = bot.bot?.app_id;
        if (!appId) throw new Error(t("slack.errors.slackDidntSayWhichApp"));
        if (appId !== slackAppId(appToken)) throw new Error(t("slack.errors.theBotTokenAndThe"));
        return appId;
    }

    async send(channel: string, content: string): Promise<string> {
        const web = this.requireWeb();
        const sent = await slackCall(() => web.chat.postMessage({ channel, text: content }));
        if (!sent.ts) throw new Error(t("slack.errors.slackDidntSayWhichMessage"));
        return sent.ts;
    }

    // ---------------------------------------------------------------------
    // interactions
    // ---------------------------------------------------------------------

    private dropInteraction(id: string): void {
        const entry = this.pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(id);
    }

    /** Keeps an interaction's trigger and response_url for Open Modal and Respond, by its trigger id. */
    private rememberInteraction(triggerId: string, responseUrl: string | null): void {
        this.dropInteraction(triggerId);
        if (this.pending.size >= PENDING_INTERACTION_CAP) {
            const oldest = this.pending.keys().next().value;
            if (oldest !== undefined) this.dropInteraction(oldest);
        }
        const timer = setTimeout(() => this.dropInteraction(triggerId), INTERACTION_TTL_MS);
        unrefTimer(timer);
        this.pending.set(triggerId, { triggerId, responseUrl, timer });
    }

    private takeInteraction(id: string): PendingInteraction {
        const entry = this.pending.get(id);
        if (!entry) throw new Error(t("slack.errors.interactionCantBeAnsweredIt", { id }));
        return entry;
    }

    /** Answers an interaction at the address Slack gave with it, and only there. */
    async respond(id: string, body: Record<string, unknown>): Promise<void> {
        this.requireWeb();
        const { responseUrl } = this.takeInteraction(id);
        if (!responseUrl) throw new Error(t("slack.errors.aGlobalShortcutOrA"));
        if (!(await slackResponseOrigins()).includes(new URL(responseUrl).origin)) throw new Error(t("slack.errors.slacksAnswerAddressForThis"));
        let response: Response;
        try {
            response = await fetch(responseUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
        } catch (err) {
            throw new Error(t("slack.errors.slackCouldntBeReached", { error: errorMessage(err) }));
        }
        const answer = await response.text();
        if (!response.ok) throw new Error(t("slack.errors.slackDidntTakeTheAnswer", { status: String(response.status), reason: answer || response.statusText }));
    }

    // ---------------------------------------------------------------------
    // Blocks
    // ---------------------------------------------------------------------

    private blocksHost(context: BotBlocksContext): SlackBlocksHost {
        return {
            web: () => this.requireWeb(),
            workspace: () => {
                if (!this.self) throw new Error(t("discord.errors.thisBotIsNotConnected"));
                return this.self.team;
            },
            status: context.status,
            uptime: () => this.health().uptimeMs,
            commands: context.commands,
            activity: () => this.activity.snapshot(),
            commandUses: (command) => this.commandUses.get(command),
            respond: (id, body) => this.respond(id, body),
            triggerId: (id) => this.takeInteraction(id).triggerId,
        };
    }

    blocks(context: BotBlocksContext): BlockSet {
        return slackBlocks(this.blocksHost(context));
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
        return slackValueChanges(project, this.blocksHost(context), (text) => this.noteProblem(text));
    }

    // ---------------------------------------------------------------------
    // lifecycle
    // ---------------------------------------------------------------------

    async stop(): Promise<void> {
        // a stop supersedes any login still in flight
        this.connectSequence++;
        await this.release();
    }

    // Lets go of the clients, leaving `error` as why it isn't running. Every
    // write happens before the socket's close is awaited: a newer attempt
    // may own the session by then.
    private async release(error?: string): Promise<void> {
        const socket = this.socket;
        this.socket = null;
        this.web = null;
        this.self = null;
        this.loggingIn = false;
        this.reconnecting = false;
        this.refreshing = false;
        this.lifetime?.abort();
        this.lifetime = null;
        this.socketError = null;
        for (const id of [...this.pending.keys()]) this.dropInteraction(id);
        this.channels = [];
        this.channelsRequest++;
        this.sessionStartedAt = null;
        this.connectionStatus = error ? { connected: false, error } : { connected: false };
        this.host.changed();
        if (socket) await this.close(socket);
    }

    // a socket that won't close may still hold its connection open
    private async close(socket: SocketModeClient): Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                socket.disconnect(),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error(t("slack.errors.itDidntCloseWithinSeconds", { seconds: DISCONNECT_MS / 1000 }))), DISCONNECT_MS);
                    unrefTimer(timer);
                }),
            ]);
        } catch (err) {
            this.noteProblem(t("slack.errors.itsConnectionToSlackDidnt", { error: errorMessage(err) }));
        } finally {
            clearTimeout(timer);
        }
    }

    async start(credential: string): Promise<void> {
        if (!credential) throw new Error(t("discord.errors.noBotTokenIsStored"));
        const attempt = ++this.connectSequence;
        await this.release();
        const { SocketModeClient, LogLevel } = await this.loadLibrary(attempt);
        if (attempt !== this.connectSequence) {
            console.warn("[BotCreator] superseded Slack connect attempt discarded before login");
            return;
        }
        this.recentMessages = [];
        this.commandsReceived = 0;

        let tokens: ReturnType<typeof readSlackCredential>;
        let web: WebClient;
        let socket: SocketModeClient;
        try {
            tokens = readSlackCredential(credential);
            web = await slackWeb(tokens.bot);
            const slackApi = await slackApiUrl();
            socket = new SocketModeClient({
                appToken: tokens.app,
                logLevel: LogLevel.ERROR,
                autoReconnectEnabled: false,
                // the session retries a connection that fails; Socket Mode's own would retry for minutes
                clientOptions: { slackApiUrl: slackApi, retryConfig: { retries: 0 } },
            });
        } catch (err) {
            return this.loginFailed(attempt, errorMessage(err), err);
        }
        if (attempt !== this.connectSequence) return;
        this.web = web;
        this.socket = socket;
        const lifetime = new AbortController();
        this.lifetime = lifetime;
        this.connectionStatus = { connected: false };
        this.loggingIn = true;
        this.host.changed();
        this.attachListeners(socket);

        let self: SlackSelf;
        try {
            try {
                const auth = await slackCall(() => web.auth.test());
                const appId = await this.appOf(web, auth.bot_id, tokens.app);
                if (!auth.user_id) throw new Error(t("slack.errors.slackDidntSayWhoThe"));
                const user = await slackCall(() => web.users.info({ user: auth.user_id! }));
                self = {
                    appId,
                    userId: auth.user_id,
                    name: user.user?.profile?.display_name || user.user?.real_name || user.user?.name || auth.user || "",
                    handle: user.user?.name || auth.user || "",
                    avatar: user.user?.profile?.image_72 ?? "",
                    team: auth.team ?? "",
                    teamId: auth.team_id ?? "",
                };
                // a stop meanwhile closed the socket; starting it now would open it again
                if (this.socket !== socket) throw new Error("a newer start or a stop took over");
                await socket.start();
            } finally {
                if (attempt === this.connectSequence) this.loggingIn = false;
            }
        } catch (err) {
            const message = this.failure(err);
            if (this.socket !== socket) {
                console.warn("[BotCreator] superseded Slack connect attempt ended:", message);
                return;
            }
            this.socket = null;
            this.web = null;
            await this.close(socket);
            return this.loginFailed(attempt, message, err);
        }
        if (this.socket !== socket) {
            console.warn("[BotCreator] superseded Slack connect attempt discarded");
            await this.close(socket);
            return;
        }
        this.self = self;
        this.connectionStatus = { connected: true };
        this.sessionStartedAt = Date.now();
        this.host.changed();
        this.emit("on-bot-ready", { bot: self.userId });
        await this.refreshChannels(web);
    }

    // Socket Mode's start rejects with nothing when the socket closes before
    // Slack's hello; the socket's own error, heard first, says why
    private failure(err: unknown): string {
        if (err !== undefined) return slackError(err);
        const why = this.socketError;
        this.socketError = null;
        return why ? t("slack.session.closedBeforeReadyWhy", { why }) : t("slack.session.closedBeforeReady");
    }

    /** `cause`: what failed, kept so the service can tell a network that dropped from a refusal */
    private loginFailed(attempt: number, message: string, cause?: unknown): never {
        if (attempt === this.connectSequence) {
            console.error("[BotCreator] Slack login failed:", message);
            this.connectionStatus = { connected: false, error: message };
            this.host.changed();
            if (!this.retrying) this.emit("on-connection-error", { error: message });
        }
        throw new Error(t("slack.errors.slackLoginFailed", { message }), { cause });
    }

    // a library that will not load is a failed connection like any other
    private async loadLibrary(attempt: number): Promise<Awaited<ReturnType<typeof loadSlack>>> {
        try {
            return await loadSlack();
        } catch (err) {
            const message = t("slack.session.libraryUnloadable", { error: errorMessage(err) });
            console.error("[BotCreator]", message);
            if (attempt === this.connectSequence) {
                this.connectionStatus = { connected: false, error: message };
                this.host.changed();
            }
            throw new Error(message);
        }
    }

    /** The channels the bot is a member of, as Slack lists them now; a newer listing wins. */
    private async refreshChannels(web: WebClient): Promise<void> {
        const request = ++this.channelsRequest;
        const found: GuildSummary[] = [];
        try {
            let cursor: string | undefined;
            do {
                const page = await slackCall(() => web.users.conversations({ types: "public_channel,private_channel", exclude_archived: true, limit: 200, ...(cursor ? { cursor } : {}) }));
                for (const c of page.channels ?? []) {
                    if (!c.id) continue;
                    const members = (c as { num_members?: number }).num_members;
                    found.push({ id: c.id, name: c.name ?? c.id, icon: "", memberCount: members ?? 0, channelCount: 0, roleCount: 0 });
                }
                cursor = page.response_metadata?.next_cursor || undefined;
            } while (cursor && found.length < MAX_CHANNELS);
        } catch (err) {
            if (request === this.channelsRequest) this.noteProblem(t("slack.errors.theChannelsItsInCouldnt", { error: errorMessage(err) }));
            return;
        }
        if (request !== this.channelsRequest || this.web !== web) return;
        this.channels = found.slice(0, MAX_CHANNELS);
        this.host.changed();
    }

    private emit(trigger: string, output: unknown): void {
        try {
            this.host.emit(trigger, output);
        } catch (err) {
            // a Blocks trigger lost must not stop the Slack event it came from
            this.noteProblem(t("discord.errors.itsEventDidntReachBlocks", { trigger, error: errorMessage(err) }));
        }
    }

    // Only the live session's socket counts: a superseded one's listeners
    // stay on it until it closes, and what it hears isn't this bot's now.
    private attachListeners(socket: SocketModeClient): void {
        socket.on("slack_event", (envelope: { type?: string; body?: any; ack?: (response?: Record<string, unknown>) => Promise<void> }) => {
            if (this.socket !== socket) return;
            // Slack waits 3 seconds for the ack, then sends it again: it's
            // acked at once, and a flow answers on its own
            envelope.ack?.().catch((err: unknown) => this.noteProblem(t("slack.errors.slacksCouldntBeAcknowledgedSo", { kind: envelope.type ?? "event", error: errorMessage(err) })));
            try {
                this.route(envelope.type ?? "", envelope.body ?? {});
            } catch (err) {
                this.noteProblem(t("slack.errors.anEventFromSlackCouldnt", { error: errorMessage(err) }));
            }
        });
        socket.on("ws_message", (data: unknown) => {
            if (this.socket !== socket) return;
            let packet: { type?: unknown; reason?: unknown };
            try {
                packet = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data as Uint8Array));
            } catch {
                // quiet: Socket Mode's own handler reports what isn't JSON
                return;
            }
            if (packet?.type === "disconnect" && (packet.reason === "warning" || packet.reason === "refresh_requested")) this.refreshing = true;
        });
        socket.on("error", (err: unknown) => {
            if (this.socket === socket) this.socketError = errorMessage(err);
        });
        // a hello after a reconnect: live again
        socket.on("connected", () => {
            if (this.socket !== socket || !this.self || this.connectionStatus.connected) return;
            this.connectionStatus = { connected: true };
            this.host.changed();
        });
        socket.on("disconnected", () => {
            if (this.socket !== socket || !this.self || this.reconnecting) return;
            if (this.refreshing) {
                // still live to whoever asks: only a replacement that fails marks it offline
                this.refreshing = false;
                this.socketError = null;
                void this.reconnect(socket);
                return;
            }
            const why = this.socketError ? t("slack.session.droppedWhy", { why: this.socketError }) : t("slack.session.dropped");
            this.socketError = null;
            console.error(`[BotCreator] ${this.id}: ${why}`);
            this.connectionStatus = { connected: false, error: why };
            this.host.changed();
            void this.reconnect(socket);
        });
    }

    /** Opens Socket Mode again after a drop, at once and then backing off, until it's back or the session ends. */
    private async reconnect(socket: SocketModeClient): Promise<void> {
        const signal = this.lifetime?.signal;
        if (!signal) return;
        this.reconnecting = true;
        let failures = 0;
        try {
            while (this.socket === socket && !signal.aborted) {
                try {
                    await socket.start();
                    return;
                } catch (err) {
                    if (this.socket !== socket) return;
                    const fatal = fatalSlackReason(err);
                    if (fatal) {
                        this.reconnecting = false;
                        await this.release(fatal);
                        this.emit("on-connection-error", { error: fatal });
                        return;
                    }
                    failures++;
                    const message = this.failure(err);
                    if (failures === 1) {
                        console.error(`[BotCreator] ${this.id}: reconnecting to Slack failed:`, message);
                        this.connectionStatus = { connected: false, error: message };
                        this.host.changed();
                        this.emit("on-connection-error", { error: message });
                    }
                    await pause(Math.min(MAX_RETRY_MS, 1000 * 2 ** (failures - 1)), signal);
                }
            }
        } finally {
            if (this.socket === socket) this.reconnecting = false;
        }
    }

    // ---------------------------------------------------------------------
    // what Slack sends
    // ---------------------------------------------------------------------

    private route(type: string, body: any): void {
        if (type === "events_api") this.onEvent(body.event ?? {});
        else if (type === "slash_commands") this.onCommand(body);
        else if (type === "interactive") this.onInteraction(body);
    }

    private isSelfOrBot(message: { user?: unknown; bot_id?: unknown; subtype?: unknown }): boolean {
        return (
            Boolean(message.bot_id) ||
            message.subtype === "bot_message" ||
            SLACK_SYSTEM_USERS.has(String(message.user)) ||
            (this.self !== null && message.user === this.self.userId)
        );
    }

    private messagePayload(message: any, channel: string) {
        const thread = str(message.thread_ts);
        return {
            message: { id: String(message.ts), channel },
            text: typeof message.text === "string" ? message.text : "",
            author: String(message.user ?? ""),
            channel,
            thread: thread && thread !== message.ts ? { id: thread, channel } : null,
        };
    }

    private onEvent(event: any): void {
        switch (event.type) {
            case "message": {
                const channel = String(event.channel ?? "");
                if (event.subtype === "message_changed") {
                    const edited = event.message ?? {};
                    if (this.isSelfOrBot(edited)) return;
                    // a link's preview or a file arriving changes the message, not its text
                    if (edited.text === event.previous_message?.text) return;
                    this.emit("message-edited", this.messagePayload(edited, channel));
                    return;
                }
                if (event.subtype === "message_deleted") {
                    if (!str(event.deleted_ts) || this.isSelfOrBot(event.previous_message ?? {})) return;
                    this.emit("message-deleted", { message: { id: event.deleted_ts, channel }, channel });
                    return;
                }
                // joins, topic changes and the like come as their own events
                if (event.subtype !== undefined && event.subtype !== "thread_broadcast" && event.subtype !== "file_share" && event.subtype !== "me_message") return;
                if (this.isSelfOrBot(event) || !str(event.user) || !str(event.ts)) return;
                const recent: RecentMessage = {
                    content: typeof event.text === "string" ? event.text : "",
                    author: event.user,
                    authorId: event.user,
                    channelId: channel,
                    guildId: str(event.team) ?? this.self?.teamId ?? null,
                    messageId: event.ts,
                };
                this.recentMessages = appendCapped(this.recentMessages, recent, RECENT_MESSAGE_CAP);
                this.host.heard(recent);
                this.emit("message-received", this.messagePayload(event, channel));
                return;
            }
            case "app_uninstalled":
            case "tokens_revoked": {
                if (event.type === "tokens_revoked" && !(event.tokens?.bot?.length > 0)) return;
                const why = event.type === "app_uninstalled" ? "The Slack app was removed from its workspace" : "The bot's Slack token was revoked";
                console.error(`[BotCreator] ${this.id}: ${why}`);
                // the release marks it offline before it waits on the socket's close
                void this.release(why);
                this.emit("on-connection-error", { error: why });
                return;
            }
            case "app_mention":
                if (this.isSelfOrBot(event) || !str(event.ts)) return;
                this.emit("bot-mentioned", this.messagePayload(event, String(event.channel ?? "")));
                return;
            case "reaction_added":
            case "reaction_removed": {
                const item = event.item ?? {};
                // like its messages, the bot's own reactions aren't heard
                if (item.type !== "message" || (this.self && event.user === this.self.userId)) return;
                this.emit(event.type === "reaction_added" ? "reaction-added" : "reaction-removed", {
                    emoji: String(event.reaction ?? ""),
                    user: String(event.user ?? ""),
                    message: { id: String(item.ts ?? ""), channel: String(item.channel ?? "") },
                    channel: String(item.channel ?? ""),
                });
                return;
            }
            case "member_joined_channel":
            case "member_left_channel": {
                const joined = event.type === "member_joined_channel";
                const payload = { user: String(event.user ?? ""), channel: String(event.channel ?? "") };
                if (!this.self || payload.user !== this.self.userId) {
                    this.emit(joined ? "member-joined" : "member-left", payload);
                    return;
                }
                // the bot's own join is its own event; its leave arrives as channel_left
                if (joined) this.emit("bot-added", { channel: payload.channel, by: str(event.inviter) ?? null });
                if (this.web) void this.refreshChannels(this.web);
                return;
            }
            case "channel_left":
            case "group_left": {
                this.emit("bot-removed", { channel: String(event.channel ?? "") });
                if (this.web) void this.refreshChannels(this.web);
                return;
            }
            case "channel_created": {
                const channel = event.channel ?? {};
                this.emit("channel-created", { channel: String(channel.id ?? ""), name: String(channel.name ?? ""), creator: String(channel.creator ?? "") });
                return;
            }
        }
    }

    private onCommand(body: any): void {
        const name = String(body.command ?? "").replace(/^\//, "").toLowerCase();
        const triggerId = str(body.trigger_id);
        this.commandsReceived++;
        this.activity.record();
        const command = this.commands.find((c) => c.name === name);
        if (!command) {
            // Slack sends a command the app's settings list; this one isn't saved in Bot Creator
            this.noteProblem(t("slack.errors.someoneUsedWhichIsntOne", { name }));
            return;
        }
        if (!triggerId) throw new Error(t("slack.errors.slackSentWithoutATrigger", { name }));
        this.commandUses.record(command);
        this.rememberInteraction(triggerId, str(body.response_url));
        this.emit(commandEventId(command), {
            interaction: triggerId,
            user: String(body.user_id ?? ""),
            channel: String(body.channel_id ?? ""),
            arguments: typeof body.text === "string" ? body.text.trim() : "",
        });
    }

    private onInteraction(body: any): void {
        const triggerId = str(body.trigger_id);
        const user = String(body.user?.id ?? "");
        switch (body.type) {
            case "block_actions": {
                if (!triggerId) return;
                this.rememberInteraction(triggerId, str(body.response_url));
                const channel = str(body.channel?.id) ?? str(body.container?.channel_id);
                const messageTs = str(body.message?.ts) ?? str(body.container?.message_ts);
                for (const action of body.actions ?? []) {
                    this.emit("button-used", {
                        "action-id": String(action.action_id ?? ""),
                        interaction: triggerId,
                        user,
                        channel,
                        message: channel && messageTs ? { id: messageTs, channel } : null,
                    });
                }
                return;
            }
            case "view_submission": {
                if (!triggerId) return;
                this.rememberInteraction(triggerId, str(body.response_urls?.[0]?.response_url));
                const values = body.view?.state?.values ?? {};
                const fields = Object.fromEntries(
                    Array.from({ length: SLACK_MODAL_FIELDS }, (_, i) => [`field-${i + 1}`, str(values[`field-${i + 1}`]?.value?.value)]),
                );
                this.emit("modal-submitted", { "callback-id": String(body.view?.callback_id ?? ""), interaction: triggerId, user, ...fields });
                return;
            }
            case "shortcut":
                if (!triggerId) return;
                this.rememberInteraction(triggerId, null);
                this.emit("shortcut-used", { "callback-id": String(body.callback_id ?? ""), interaction: triggerId, user });
                return;
            case "message_action": {
                if (!triggerId) return;
                this.rememberInteraction(triggerId, str(body.response_url));
                const channel = String(body.channel?.id ?? "");
                this.emit("message-shortcut-used", {
                    "callback-id": String(body.callback_id ?? ""),
                    interaction: triggerId,
                    user,
                    message: { id: String(body.message?.ts ?? ""), channel },
                    channel,
                });
                return;
            }
        }
    }

    // ---------------------------------------------------------------------
    // commands
    // ---------------------------------------------------------------------

    syncError(): string | null {
        return null;
    }

    /**
     * Slack's Web API can't register slash commands: a person adds each one
     * in the app's settings (Slash Commands), and the Commands tab says so.
     * So nothing is ever registered from here, and nothing failed.
     */
    async syncCommands(): Promise<{ registered: boolean; syncError: string | null }> {
        return { registered: false, syncError: null };
    }

    /** Nothing to clear: the commands live in the app's settings, where the person added them. */
    async clearCommands(): Promise<void> {}
}
