// What the service keeps between runs: the bot list in the panel config and
// each bot's token in the vault.
import { t } from "./lang";
import { config, secretsApi, errorMessage, SerialQueue } from "@mileniumhq/paperapi";
import {
    BOTS_VERSION,
    PANEL_ID,
    newTokenName,
    readBotsConfig,
    tokenName,
    tokenOwner,
    type StoredBot,
} from "./bots";
import { bots, logFailure, panel, publish, reportFailure, requireReadable, type BotEntry } from "./registry";

/** Makes the entry for a saved bot: its session and its host. */
type CreateEntry = (stored: StoredBot, hasToken: boolean) => BotEntry;

// writes run one after another, each saving the list as it is then, so an
// older write never lands after a newer one
const writing = new SerialQueue();
/** One change to a bot's saved fields at a time (its switch, its commands): each is made on what the last one left
 * saved, so a failed save goes back to that and can't take a later change down with it. */
export const changing = new SerialQueue();

export function saveBots(): Promise<void> {
    const write = writing.run(async () => {
        const document = {
            ...panel.savedExtras,
            version: BOTS_VERSION,
            bots: [...bots.values()].map((entry) => entry.stored),
        };
        try {
            await config.set(document, PANEL_ID);
        } catch (err) {
            throw new Error(t("saved.couldNotSave", { error: errorMessage(err) }));
        }
    });
    // the caller hears of a failed write, and the log too
    write.catch(logFailure("saving the bots failed"));
    return write;
}

/** Resolves once every save made so far has been answered: the daemon has written it. */
export function savesSettled(): Promise<void> {
    return writing.settled();
}

export async function readToken(id: string): Promise<string | null> {
    const stored = await secretsApi.get(tokenName(id), PANEL_ID);
    return stored.found && stored.value ? stored.value : null;
}

/** The new token the page left for a bot, taken out of the vault: it is saved again only once it has been checked. */
export async function takeNewToken(id: string): Promise<string | null> {
    const left = await secretsApi.get(newTokenName(id), PANEL_ID);
    await secretsApi.delete(newTokenName(id), PANEL_ID);
    return left.found && left.value ? left.value : null;
}

/**
 * Tokens no saved bot holds: a new token never checked, or one the page saved
 * for a bot whose add never reached the service. Nothing is forgotten while
 * the saved bots can't be read.
 */
export async function forgetStrayTokens(): Promise<void> {
    if (panel.botsError) return;
    for (const name of await secretsApi.list(PANEL_ID)) {
        const owner = tokenOwner(name);
        if (!owner || (owner.kind === "token" && bots.has(owner.bot))) continue;
        await secretsApi.delete(name, PANEL_ID);
        console.log(`[BotCreator] forgot ${owner.kind === "new" ? "an unchecked new token" : "the token of a bot that was never added"} (${owner.bot})`);
    }
}

/** Reads the saved bots into the registry; throws why they can't be read. */
export async function loadBots(create: CreateEntry): Promise<void> {
    const saved = await config.get<unknown>(PANEL_ID);
    const read = readBotsConfig(saved);
    // fields older versions saved, which nothing reads, are dropped: legacyBot and
    // setupGuideSeen, and a reset bot's from before v0.3
    const {
        bots: _bots, version: _version, legacyBot: _legacyBot, setupGuideSeen: _setupGuideSeen,
        configured: _configured, applicationId: _applicationId, commands: _commands,
        ...extras
    } = (saved ?? {}) as Record<string, unknown>;
    panel.savedExtras = extras;
    for (const stored of read.bots) bots.set(stored.id, create(stored, false));
}
