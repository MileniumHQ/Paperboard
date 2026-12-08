// One bot's live session, whatever its platform: the service runs a
// Discord, Telegram or Slack session behind this one shape, so adding,
// switching, re-tokening, deleting and showing a bot is the same code for
// all three. What only one platform has stays in its own files.
export type { BotWidgetStatus, Health, RecentMessage } from "./contract";
import type { BlockEventDefinition, BlockSet, BlocksProjectHandle } from "@mileniumhq/paperapi";
import type { BotWidgetStatus, Health, RecentMessage } from "./contract";
import type { Platform } from "./platforms";
import type { CommandActivityRecorder, CommandUseCounter } from "./commandActivity";
import type { GuildSummary, SlashCommandDefinition } from "./types";
import type { BotStatus } from "./blocks/bots";

/**
 * Whether the bot is connected, and why not. Never inferred: a failed login
 * or a dropped connection records its reason here, so no window shows a bot
 * online that isn't.
 */
export interface ConnectionStatus {
    connected: boolean;
    error?: string;
}

/** Where a session's events go: the service maps them to the bot's project. */
export interface SessionHost {
    /** fires one of this bot's triggers, by its id inside the bot's project */
    emit(trigger: string, output: unknown): void;
    /** a message the bot heard, for its Overview */
    heard(message: RecentMessage): void;
    /** the bot's identity, connection or places changed; the service republishes it */
    changed(): void;
    /** something went wrong with no button waiting to say it (a sentence about the bot); the service tells the person */
    problem(text: string): void;
}

/** Who a bot is on its platform, as of its live session. */
export interface BotIdentity {
    /** the platform's id for the bot: a Discord application, a Telegram bot, a Slack app */
    id: string;
    name: string;
    /** a picture's address; empty for the platform's default */
    avatar: string;
}

/** What a bot's own blocks need of the service, beside its session. */
export interface BotBlocksContext {
    status(): BotStatus;
    /** its commands, as saved */
    commands(): SlashCommandDefinition[];
}

/** What a session's trigger fires in the bot's project. */
export interface FiredEvent {
    event: string;
    payload: Record<string, unknown>;
}

export interface BotSession {
    readonly platform: Platform;
    /** commands used per hour, for the Command activity widget; outlives reconnects */
    readonly activity: CommandActivityRecorder;
    /** each command's uses and last use, for Blocks; outlives reconnects */
    readonly commandUses: CommandUseCounter;
    /** the bot's saved commands, live: an incoming command is looked up here */
    commands: SlashCommandDefinition[];
    /** a login tried again after its platform couldn't be reached: its failure was told to the flows already, so it isn't again */
    retrying: boolean;

    status(): ConnectionStatus;
    /** logging in, which a rate limit can stretch to minutes */
    connecting(): boolean;
    connected(): boolean;
    /** records why the bot can't run without trying to log in (no token) */
    fail(message: string): void;
    /** a failure no button waits for: logged, and told to the person as the bot's problem */
    noteProblem(text: string): void;

    /** logs in with the bot's credential; a newer start or a stop wins over this one */
    start(credential: string): Promise<void>;
    stop(): Promise<void>;
    /**
     * The id a credential logs in as, asked of the platform without touching
     * the live session; throws what the platform refused.
     */
    checkCredential(credential: string): Promise<string>;

    /** who the bot is, while it is connected */
    identity(): BotIdentity | null;
    /** the servers or channels it is in, while connected; none on a platform that can't list them */
    places(): GuildSummary[];
    /** `tag` is the bot's handle as the platform writes it, "@" included */
    info(): { name: string; avatar: string; tag: string; guildCount: number; applicationId: string; connected: boolean; lastError: string | null; recentMessages: RecentMessage[] };
    health(): Health;
    /** the Bot status widget's view of the live session; the service adds the platform */
    widgetStatus(configured: boolean, saved: { name: string; avatar: string }): Omit<BotWidgetStatus, "platform">;
    /** sends `content` to a channel or chat as the bot; the message's id */
    send(place: string, content: string): Promise<string>;

    /** why the bot's commands aren't all on its platform, as of the last sync; null when they are */
    syncError(): string | null;
    /** sets the platform to the saved commands (and `scopesToClear` to none); offline is "not registered", not an error */
    syncCommands(scopesToClear?: string[]): Promise<{ registered: boolean; syncError: string | null }>;
    /** takes the bot's commands off its platform with its credential alone, so a bot that is off is cleared too */
    clearCommands(credential: string, scopes?: string[]): Promise<void>;

    /** the bot's commands, values and events in Blocks, bound to this session */
    blocks(context: BotBlocksContext): BlockSet;
    /** one saved command's Blocks event */
    commandEvent(command: SlashCommandDefinition): BlockEventDefinition;
    /** a trigger this session emitted, as the event and payload its project fires */
    blockEvent(trigger: string, output: unknown): FiredEvent;
    /** an event's name as a person reads it, for saying it didn't run */
    eventName(id: string): string;
    /** tells Blocks when one of the bot's values changed, once its project is registered; returns the notifier */
    valueChanges(project: BlocksProjectHandle, context: BotBlocksContext): () => void;
}
