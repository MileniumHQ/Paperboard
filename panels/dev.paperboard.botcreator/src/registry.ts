// The bots the service runs, and what every window is told of them. Each
// entry pairs a saved bot with its live session; the rest of the service
// (persistence, Blocks, commands, the bot flows, the calls) works on these.
import { t } from "./lang";
import type { BlocksProjectHandle, ContractContext } from "@mileniumhq/paperapi";
import type { botCreatorContract } from "./contract";
import { isBotId, PANEL_ID, type BotSummary, type BotsServiceState, type StoredBot } from "./bots";
import type { BotSession } from "./session";
import { errorMessage, problemsApi } from "@mileniumhq/paperapi";

export interface BotEntry {
    stored: StoredBot;
    session: BotSession;
    hasToken: boolean;
    /** its delete has begun, or is done: nothing logs it in again */
    deleting: boolean;
    /** why the bot's blocks are not in Blocks, when they aren't */
    blocksError: string | null;
    /** the bot's Blocks project, once defined; null while it isn't */
    blocks: BlocksProjectHandle | null;
    /** tells Blocks which of the bot's values changed, once its project is registered */
    blocksChanged: (() => void) | null;
    /** online as of the last change Blocks heard of, for When a Bot Goes Online and Offline */
    online: boolean;
    /** the next login, while its platform couldn't be reached; any other start or stop cancels it */
    retry: ReturnType<typeof setTimeout> | null;
}

export const bots = new Map<string, BotEntry>();
// the applications of bots still logging in to be added: a second add of the same token is a twin
export const adding = new Set<string>();

export const panel = {
    // the config as read, so fields this version doesn't know are written back
    savedExtras: {} as Record<string, unknown>,
    // why the saved bots couldn't be read; nothing is written over them meanwhile
    botsError: null as string | null,
    ctx: null as ContractContext<typeof botCreatorContract> | null,
};

export function summary(entry: BotEntry): BotSummary {
    const { stored, session } = entry;
    const connected = session.connected();
    return {
        id: stored.id,
        platform: stored.platform,
        name: stored.name,
        avatar: stored.avatar,
        applicationId: stored.applicationId,
        enabled: stored.enabled,
        connected,
        connecting: session.connecting(),
        hasToken: entry.hasToken,
        lastError: entry.blocksError ?? session.status().error ?? null,
        guildCount: connected ? session.places().length : 0,
        guilds: connected ? session.places().slice(0, 100) : [],
        createdAt: stored.createdAt,
        commands: stored.commands,
        commandSyncError: session.syncError(),
    };
}

// what every window was last told: an announcement that changes nothing
// (a member joins a server the windows show no count for) is not sent
let published = "";

export function publish(): void {
    const state: BotsServiceState = { bots: [...bots.values()].map(summary), botsError: panel.botsError };
    const next = JSON.stringify(state);
    if (!panel.ctx || next === published) return;
    published = next;
    panel.ctx.setState(state);
}

export function requireReadable(): void {
    if (panel.botsError) throw new Error(t("registry.unreadable", { error: panel.botsError }));
}

export function requireBot(id: unknown): BotEntry {
    const entry = typeof id === "string" ? bots.get(id) : undefined;
    if (!entry) throw new Error(isBotId(id) ? t("registry.botDeleted") : t("registry.botIdRequired"));
    return entry;
}

/** What the platform knows the bot by, as of the live session or the last login. */
export function appIdOf(entry: BotEntry): string {
    return entry.session.identity()?.id || entry.stored.applicationId;
}

/** A failure whose caller hears it too: the log keeps the details. */
export function logFailure(what: string) {
    return (err: unknown) => console.error(`[BotCreator] ${what}:`, errorMessage(err));
}

/**
 * A failure no button waits for, told to the person as the panel's problem:
 * `id` names it and never changes, `what` is a sentence such as "Saving the bots failed".
 */
export function reportFailure(id: string, what: string) {
    return (err: unknown) => problemsApi.report(PANEL_ID, { key: id, title: what, message: errorMessage(err) });
}

/** Something that went wrong with a bot, no button waiting: a sentence about it, under its name. */
export function reportBotProblem(entry: BotEntry, text: string): void {
    problemsApi.report(PANEL_ID, { key: `${entry.stored.id}:${text.slice(0, 160)}`, title: entry.stored.name, message: text });
}
