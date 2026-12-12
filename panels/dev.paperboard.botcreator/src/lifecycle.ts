// A bot's life in the service: added from a token, started, turned on and
// off, given a new token, and deleted with everything it had.
import { t } from "./lang";
import { secretsApi, errorMessage, problemsApi } from "@mileniumhq/paperapi";
import { capitalize } from "@mileniumhq/paperapi/strings";
import { credentialId, defaultBotName, isPlatform, PLATFORM_INFO } from "./platforms";
import { MAX_BOTS, PANEL_ID, isBotId, tokenName, type BotSummary, type DeleteBotResult } from "./bots";
import { adding, bots, logFailure, publish, requireReadable, summary, type BotEntry } from "./registry";
import { changing, readToken, saveBots, takeNewToken } from "./persistence";
import { botsChanged, createEntry, firePanelEvent, noteIdentity, noteOnline, registerBlocks } from "./blocksBridge";
import { couldntReach } from "./reach";

/**
 * The bot's saved token. Why there is none (none is saved, or the vault
 * couldn't be read) becomes the bot's error, on its card and in its
 * Overview, and is thrown.
 */
async function savedToken(entry: BotEntry): Promise<string> {
    const refuse = (message: string): never => {
        entry.session.fail(message);
        throw new Error(message);
    };
    let token: string | null;
    try {
        token = await readToken(entry.stored.id);
    } catch (err) {
        return refuse(t("lifecycle.tokenUnreadable", { error: errorMessage(err) }));
    }
    entry.hasToken = Boolean(token);
    return token ?? refuse(t("lifecycle.noTokenSaved"));
}

/** the first wait before a bot whose platform couldn't be reached logs in again; each one after is twice as long */
export const FIRST_RETRY_MS = 5_000;
/** the longest wait between those logins */
export const MAX_RETRY_MS = 10 * 60_000;

/** each bot's latest login started by connectRetrying */
const attempts = new WeakMap<BotEntry, number>();

/** Lets go of a login waiting to try again: another start, a stop or a delete takes over. */
function cancelRetry(entry: BotEntry): void {
    if (entry.retry) clearTimeout(entry.retry);
    entry.retry = null;
}

/** "in 5 seconds", "in 2 minutes": how long until the bot tries again. */
const inTime = (ms: number) => (ms < 60_000 ? t("lifecycle.inSeconds", { count: Math.round(ms / 1000) }) : t("lifecycle.inMinutes", { count: Math.round(ms / 60_000) }));

/**
 * Logs a saved bot in; when its platform couldn't be reached (the network, not
 * a refusal) it tries again, waiting longer each time, until it connects or is
 * turned off, deleted or started another way. The bot's error says it will.
 */
async function connectRetrying(entry: BotEntry, failures = 0): Promise<void> {
    // a login another start replaced fails late: it must not mark the newer one or retry it
    const attempt = (attempts.get(entry) ?? 0) + 1;
    attempts.set(entry, attempt);
    const current = () => attempts.get(entry) === attempt;
    entry.session.retrying = failures > 0;
    try {
        await connect(entry);
    } catch (err) {
        if (!current() || !couldntReach(err) || entry.deleting || !entry.stored.enabled || bots.get(entry.stored.id) !== entry) throw err;
        const wait = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** failures);
        // what a person needs first, then the network's own words
        const platform = PLATFORM_INFO[entry.stored.platform].name;
        const detail = (entry.session.status().error ?? errorMessage(err)).replace(t("platforms.unreachable", { platform, error: "" }), "");
        const when = inTime(wait);
        entry.session.fail(detail
            ? t("lifecycle.unreachableWhy", { platform, when, detail: `${capitalize(detail)}${/[.!?]$/.test(detail) ? "" : "."}` })
            : t("lifecycle.unreachable", { platform, when }));
        cancelRetry(entry);
        entry.retry = setTimeout(() => {
            entry.retry = null;
            connectRetrying(entry, failures + 1)
                // quiet: the reason is the bot's error, on its card and in its Overview
                .catch((why: unknown) => console.error(`[BotCreator] ${entry.stored.name} didn't connect:`, errorMessage(why)))
                .finally(publish);
        }, wait);
        // a bot waiting to try again doesn't keep a stopping service alive
        entry.retry.unref?.();
        throw err;
    } finally {
        if (current()) entry.session.retrying = false;
    }
}

/** Connects a saved bot with its vault token; the reason it can't is the bot's error. */
export async function connect(entry: BotEntry): Promise<void> {
    cancelRetry(entry);
    const token = await savedToken(entry);
    // deleted while its token was read: a login now would be one nothing stops
    if (entry.deleting) throw new Error(t("lifecycle.wasDeleted", { name: entry.stored.name }));
    await entry.session.start(token);
}

/** Brings the session in line with the bot's switch: logged in when it's on, stopped (and its last error gone) when it's off. */
async function follow(entry: BotEntry): Promise<void> {
    if (entry.stored.enabled) await connectRetrying(entry);
    else {
        cancelRetry(entry);
        await entry.session.stop();
    }
}

export async function setEnabled(entry: BotEntry, enabled: boolean): Promise<void> {
    await changing.run(async () => {
        if (entry.stored.enabled === enabled) return;
        entry.stored = { ...entry.stored, enabled };
        try {
            await saveBots();
        } catch (err) {
            // the switch goes back to what is saved, and says why; only the
            // switch, so a change made meanwhile (a rename) stays
            entry.stored = { ...entry.stored, enabled: !enabled };
            throw err;
        }
        publish();
    });
    await follow(entry);
}

/** Adds a saved bot's blocks to Blocks. The daemon is local, so this is quick, and it's done before the service is
 * ready: a flow that runs at startup finds the bot's blocks registered. */
export async function registerEntry(entry: BotEntry): Promise<void> {
    try {
        await registerBlocks(entry);
    } catch (err) {
        entry.blocksError = t("lifecycle.blocksNotAdded", { error: errorMessage(err) });
        console.error(`[BotCreator] ${entry.stored.name}:`, entry.blocksError);
    }
}

/** Logs a saved bot in, which can stall on a rate limit, so it runs after the service is ready. */
export async function connectEntry(entry: BotEntry): Promise<void> {
    try {
        if (entry.stored.enabled) await connectRetrying(entry);
        else await savedToken(entry);
    } catch (err) {
        // quiet: the reason is the bot's error, on its card and in its Overview
        console.error(`[BotCreator] ${entry.stored.name} didn't connect:`, errorMessage(err));
    }
    publish();
}

/**
 * Adds a bot for `platform` whose token the panel saved in the vault under
 * its id, once it logs in. A bot that doesn't log in is forgotten, token and all.
 */
export async function addBot(id: unknown, platform: unknown): Promise<BotSummary> {
    requireReadable();
    if (!isBotId(id)) throw new Error(t("lifecycle.botIdRequired"));
    if (!isPlatform(platform)) throw new Error(t("calls.notPlatform", { platform: String(platform) }));
    if (bots.has(id)) throw new Error(t("lifecycle.alreadyAdded"));
    const saved = await readToken(id);
    if (!saved) throw new Error(t("lifecycle.noTokenForNew"));
    const forget = () => secretsApi.delete(tokenName(id), PANEL_ID).catch(logFailure("forgetting the refused token failed"));
    const applicationId = credentialId(platform, saved);
    if (!applicationId) {
        await forget();
        throw new Error(t("lifecycle.notBotToken", { platform: PLATFORM_INFO[platform].name }));
    }
    // the twin key names the platform: a Telegram and a Discord bot can share digits
    const key = `${platform}:${applicationId}`;
    const twin = [...bots.values()].find((entry) => entry.stored.platform === platform && entry.stored.applicationId === applicationId);
    if (twin || adding.has(key)) {
        await forget();
        throw new Error(t("lifecycle.twin", { name: twin ? twin.stored.name : t("lifecycle.anotherBeingAdded") }));
    }
    if (bots.size + adding.size >= MAX_BOTS) {
        await forget();
        throw new Error(t("lifecycle.tooMany", { max: MAX_BOTS }));
    }
    adding.add(key);
    const entry = createEntry({
        id,
        platform,
        name: defaultBotName(platform),
        avatar: "",
        applicationId,
        enabled: true,
        commands: [],
        createdAt: Date.now(),
    }, true);
    // the project first, so the bot's first events have somewhere to go
    try {
        await registerBlocks(entry);
        await entry.session.start(saved);
        bots.set(id, entry);
        noteIdentity(entry);
        await saveBots();
    } catch (err) {
        bots.delete(id);
        await entry.session.stop();
        if (entry.blocks) await entry.blocks.remove().catch(logFailure("removing the refused bot's Blocks project failed"));
        await forget();
        throw err;
    } finally {
        adding.delete(key);
    }
    publish();
    botsChanged();
    firePanelEvent("bot-added", { bot: id });
    noteOnline(entry);
    return summary(entry);
}

/**
 * Replaces a bot's token with the new one the panel left in the vault, once
 * its platform takes it as this bot's, then logs the bot in with it if it's
 * on (one that's off drops the error its old token left). A token the
 * platform refuses, or one for another bot, leaves the saved token as it was.
 */
export async function replaceToken(entry: BotEntry): Promise<void> {
    requireReadable();
    const token = await takeNewToken(entry.stored.id);
    if (!token) throw new Error(t("lifecycle.noNewToken"));
    // a token for another bot would quietly turn this bot into that one
    const { platform, applicationId: expected } = entry.stored;
    const other = t("lifecycle.differentBot");
    const named = credentialId(platform, token);
    if (!named) throw new Error(t("lifecycle.notBotToken", { platform: PLATFORM_INFO[platform].name }));
    if (expected && named !== expected) throw new Error(other);
    let user: string;
    try {
        user = await entry.session.checkCredential(token);
    } catch (err) {
        throw new Error(t("lifecycle.refusedNewToken", { platform: PLATFORM_INFO[platform].name, error: errorMessage(err) }));
    }
    if (expected && user !== expected) throw new Error(other);
    await changing.run(async () => {
        // deleted while its platform was asked: its token isn't kept, and it doesn't come back online
        if (bots.get(entry.stored.id) !== entry) throw new Error(t("lifecycle.wasDeleted", { name: entry.stored.name }));
        await secretsApi.set(tokenName(entry.stored.id), token, PANEL_ID);
        entry.hasToken = true;
    });
    // the token is replaced: the login it starts can take minutes on a rate
    // limit, and how it goes is the bot's to say, on its card and its Overview
    follow(entry).catch(logFailure(`${entry.stored.name} didn't connect with its new token`));
}

/** Logs a bot that's on in again, with its saved token. */
export async function restart(entry: BotEntry): Promise<void> {
    if (!entry.stored.enabled) throw new Error(t("lifecycle.isOff", { name: entry.stored.name }));
    await connectRetrying(entry);
}

/** Takes the bot, its token and its Blocks project away, and saves that. */
async function removeBot(entry: BotEntry): Promise<void> {
    const id = entry.stored.id;
    // deleted from another window meanwhile
    if (bots.get(id) !== entry) throw new Error(t("lifecycle.wasDeleted", { name: entry.stored.name }));
    entry.deleting = true;
    cancelRetry(entry);
    // each step lands before the next, so a retry picks up where a
    // failed one stopped
    let failed = (error: string) => t("lifecycle.cantStop", { error });
    try {
        await entry.session.stop();
        failed = (error) => t("lifecycle.cantRemoveBlocks", { error });
        if (entry.blocks) {
            await entry.blocks.remove();
            entry.blocks = null;
            entry.blocksChanged = null;
        }
        failed = (error) => t("lifecycle.cantDeleteToken", { error });
        await secretsApi.delete(tokenName(id), PANEL_ID);
        failed = (error) => t("lifecycle.cantSaveList", { error });
        bots.delete(id);
        try {
            await saveBots();
        } catch (err) {
            bots.set(id, entry);
            throw err;
        }
    } catch (err) {
        entry.deleting = false;
        publish();
        throw new Error(failed(errorMessage(err)));
    }
}

/**
 * Clears a bot's commands on its platform, stops it and removes it, its
 * token and its Blocks project. When the platform refuses the clear (a reset
 * token, a deleted application) the bot stays and the refusal is given,
 * unless `anyway`: then the clear is skipped and its commands stay there.
 */
export async function deleteBot(entry: BotEntry, anyway = false): Promise<DeleteBotResult> {
    requireReadable();
    const id = entry.stored.id;
    // with its saved token, online or off; a bot with no token has nothing
    // left to reach its platform with
    const token = anyway ? null : await readToken(id);
    if (token) {
        try {
            await entry.session.clearCommands(token);
        } catch (err) {
            return { refused: errorMessage(err) };
        }
    }
    // in turn with a new token's save, which would leave one behind
    await changing.run(() => removeBot(entry));
    // what went wrong with it goes with it (reportBotProblem keys them by its id)
    problemsApi.clear(PANEL_ID, { prefix: `${id}:` });
    publish();
    botsChanged();
    firePanelEvent("bot-deleted", { name: entry.stored.name });
    return { deleted: id };
}
