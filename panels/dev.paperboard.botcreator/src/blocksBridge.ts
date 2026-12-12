// What a bot's session tells Blocks and every window: its events, as its own
// project's events and the panel's (When a Bot Goes Online), its identity,
// and the project its blocks are registered into.
import { t } from "./lang";
import type { Client } from "discord.js";
import { blocksApi, errorMessage } from "@mileniumhq/paperapi";
import { botStatus, panelBlocks, type BotsBlocksHost } from "./blocks/bots";
import { PANEL_ID, type StoredBot } from "./bots";
import type { BotBlocksContext, BotSession, RecentMessage, SessionHost } from "./session";
import { DiscordSession } from "./discordSession";
import { TelegramSession } from "./telegram/session";
import { telegramBlockTypes } from "./telegram/blockTypes";
import { SlackSession } from "./slack/session";
import { slackBlockTypes } from "./slack/blockTypes";
import type { Platform } from "./platforms";
import { bots, panel, publish, reportBotProblem, reportFailure, summary, type BotEntry } from "./registry";
import { saveBots } from "./persistence";

// why the panel's Blocks types and builders couldn't be registered; no bot's blocks can be then
let panelBlocksError: string | null = null;
// the panel's own blocks are registered, so its events can fire
let panelBlocksReady = false;
// the panel's own events by id, as a flow names them
let panelEventNames = new Map<string, string>();

/** Registers the panel's own types, builders and bot blocks; every bot's blocks use them. */
export async function registerPanelBlocks(host: BotsBlocksHost): Promise<void> {
    try {
        const own = panelBlocks(connectedClients, host, [...telegramBlockTypes(() => connected(TelegramSession)), ...slackBlockTypes(() => connected(SlackSession))]);
        await blocksApi.panel(PANEL_ID).register(own);
        panelEventNames = new Map((own.events ?? []).map((e) => [e.id, e.name]));
        panelBlocksReady = true;
    } catch (err) {
        panelBlocksError = errorMessage(err);
        console.error("[BotCreator] registering the Blocks types failed:", panelBlocksError);
    }
}

function sessionHost(id: string, entry: () => BotEntry): SessionHost {
    return {
        emit(trigger: string, output: unknown) {
            void fireBlocksEvent(entry(), trigger, output);
            if (trigger === "on-connection-error" && bots.has(id)) {
                firePanelEvent("bot-connection-failed", { bot: id, error: String((output as { error?: unknown } | null)?.error ?? "") });
            }
        },
        // a bot's Overview shows its messages live
        heard(message: RecentMessage) {
            panel.ctx?.emit("message", { bot: id, ...message });
        },
        changed() {
            const known = bots.get(id);
            if (known) noteIdentity(known);
            publish();
            entry().blocksChanged?.();
            if (known) noteOnline(known);
        },
        problem: (text: string) => reportBotProblem(entry(), text),
    };
}

/**
 * One of the panel's own Blocks events, once the panel's blocks are
 * registered. One that fails is the bot's problem while the bot is there.
 */
export function firePanelEvent(event: string, payload: Record<string, unknown>): void {
    if (!panelBlocksReady) return;
    blocksApi.panel(PANEL_ID).fire(event, payload).catch((err) => {
        const entry = typeof payload.bot === "string" ? bots.get(payload.bot) : undefined;
        const name = panelEventNames.get(event) ?? event;
        if (entry) entry.session.noteProblem(t("bots.errors.didntRun", { name, error: errorMessage(err) }));
        else reportFailure(`event:${event}`, t("bots.errors.didntRun2", { name }))(err);
    });
}

/** Tells Blocks the list of bots changed. */
export function botsChanged(): void {
    if (!panelBlocksReady) return;
    blocksApi.panel(PANEL_ID).changed("bots").catch(reportFailure("bots-changed", t("bots.errors.theChangeToTheBot")));
}

/** Fires When a Bot Goes Online or Offline, when the bot did since Blocks last heard. */
export function noteOnline(entry: BotEntry): void {
    const online = entry.session.connected();
    if (online === entry.online) return;
    entry.online = online;
    if (online) firePanelEvent("bot-online", { bot: entry.stored.id });
    else firePanelEvent("bot-offline", { bot: entry.stored.id, error: entry.session.status().error ?? null });
}

/** The trigger as the bot's Blocks event, once the bot's blocks are registered; one that fails is in its Overview. */
async function fireBlocksEvent(entry: BotEntry, trigger: string, output: unknown): Promise<void> {
    if (!entry.blocks) return;
    let event = trigger;
    try {
        const fired = entry.session.blockEvent(trigger, output);
        event = fired.event;
        await entry.blocks.fire(fired.event, fired.payload);
    } catch (err) {
        entry.session.noteProblem(t("bots.errors.didntRun3", { eventName: entry.session.eventName(event), error: errorMessage(err) }));
    }
}

// the bot's name and avatar are its platform's: kept as of the last login,
// so the home screen and Blocks name an offline bot the way it was last seen
export function noteIdentity(entry: BotEntry): void {
    const user = entry.session.identity();
    if (!user) return;
    const { name, avatar } = user;
    if (name === entry.stored.name && avatar === entry.stored.avatar && user.id === entry.stored.applicationId) return;
    const renamed = name !== entry.stored.name;
    entry.stored = { ...entry.stored, name, avatar, applicationId: user.id };
    saveBots().catch((err) => entry.session.noteProblem(t("bots.errors.itsNewNameAndPicture", { error: errorMessage(err) })));
    if (renamed && entry.blocks) {
        entry.blocks.update({ name, icon: "smart_toy" }).catch((err) => entry.session.noteProblem(t("bots.errors.itsBlocksProjectWasntRenamed", { name, error: errorMessage(err) })));
    }
}

function createSession(platform: Platform, stored: StoredBot, host: SessionHost): BotSession {
    switch (platform) {
        case "discord": {
            const session = new DiscordSession(stored.id, host);
            session.applicationId = stored.applicationId;
            return session;
        }
        case "telegram":
            return new TelegramSession(stored.id, host);
        case "slack":
            return new SlackSession(stored.id, host);
    }
}

export function createEntry(stored: StoredBot, hasToken: boolean): BotEntry {
    // the session's host reaches the entry it belongs to, made just below
    let entry: BotEntry | null = null;
    const session = createSession(stored.platform, stored, sessionHost(stored.id, () => entry!));
    session.commands = stored.commands;
    entry = { stored, session, hasToken, deleting: false, blocksError: null, blocks: null, blocksChanged: null, online: false, retry: null };
    return entry;
}

/** What a bot's blocks need of it beside its session. */
function blocksContext(entry: BotEntry): BotBlocksContext {
    return {
        status: () => botStatus(summary(entry)),
        commands: () => entry.stored.commands,
    };
}

/** The bots of one platform connected now, whose sessions that platform's types look things up with. */
function connected<T extends BotSession>(kind: abstract new (...args: never[]) => T): T[] {
    return [...bots.values()].flatMap((entry) => (entry.session instanceof kind && entry.session.connected() ? [entry.session] : []));
}

/** The Discord bots connected now, whose clients a Discord type's fields look things up with. */
function connectedClients(bot?: string): Client[] {
    const entries = bot === undefined ? [...bots.values()] : [bots.get(bot)].filter((e): e is BotEntry => e !== undefined);
    return entries.flatMap((entry) => (entry.session instanceof DiscordSession && entry.session.connected() && entry.session.client ? [entry.session.client] : []));
}

/** Defines the bot's Blocks project and registers its commands, values and events into it. */
export async function registerBlocks(entry: BotEntry): Promise<void> {
    if (panelBlocksError) throw new Error(t("bots.errors.botCreatorsTypesArentIn", { panelBlocksError }));
    const blocks = await blocksApi.defineProject({ id: entry.stored.id, name: entry.stored.name, icon: "smart_toy" }, PANEL_ID);
    entry.blocks = blocks;
    await blocks.register(() => entry.session.blocks(blocksContext(entry)));
    if (entry.stored.commands.length) await blocks.register(() => ({ events: entry.stored.commands.map((command) => entry.session.commandEvent(command)) }));
    entry.blocksChanged = entry.session.valueChanges(blocks, blocksContext(entry));
    entry.blocksError = null;
}
