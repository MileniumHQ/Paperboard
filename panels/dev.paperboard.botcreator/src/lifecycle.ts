// A bot's life in the service: added from a token, started, turned on and
// off, given a new token, and deleted with everything it had.
import { secretsApi, errorMessage, problemsApi } from "@mileniumhq/paperapi";
import { credentialId, isPlatform, PLATFORM_INFO } from "./platforms";
import { MAX_BOTS, PANEL_ID, isBotId, tokenName, type BotSummary, type DeleteBotResult } from "./bots";
import { adding, bots, logFailure, publish, requireReadable, summary, type BotEntry } from "./registry";
import { changing, readToken, saveBots, takeNewToken } from "./persistence";
import { botsChanged, createEntry, firePanelEvent, noteIdentity, noteOnline, registerBlocks } from "./blocksBridge";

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
        return refuse(`Its token couldn't be read from Paperboard's vault: ${errorMessage(err)}`);
    }
    entry.hasToken = Boolean(token);
    return token ?? refuse("No token is saved for this bot. Replace its token in Configuration.");
}

/** Connects a saved bot with its vault token; the reason it can't is the bot's error. */
export async function connect(entry: BotEntry): Promise<void> {
    const token = await savedToken(entry);
    // deleted while its token was read: a login now would be one nothing stops
    if (entry.deleting) throw new Error(`${entry.stored.name} was deleted.`);
    await entry.session.start(token);
}

/** Brings the session in line with the bot's switch: logged in when it's on, stopped (and its last error gone) when it's off. */
async function follow(entry: BotEntry): Promise<void> {
    if (entry.stored.enabled) await connect(entry);
    else await entry.session.stop();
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
        entry.blocksError = `Its blocks couldn't be added to Blocks: ${errorMessage(err)}`;
        console.error(`[BotCreator] ${entry.stored.name}:`, entry.blocksError);
    }
}

/** Logs a saved bot in, which can stall on a rate limit, so it runs after the service is ready. */
export async function connectEntry(entry: BotEntry): Promise<void> {
    try {
        if (entry.stored.enabled) await connect(entry);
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
    if (!isBotId(id)) throw new Error("A bot id is required.");
    if (!isPlatform(platform)) throw new Error(`"${String(platform)}" isn't a platform Bot Creator makes bots for.`);
    if (bots.has(id)) throw new Error("This bot is already added.");
    const saved = await readToken(id);
    if (!saved) throw new Error("No token was saved for the new bot.");
    const forget = () => secretsApi.delete(tokenName(id), PANEL_ID).catch(logFailure("forgetting the refused token failed"));
    const applicationId = credentialId(platform, saved);
    if (!applicationId) {
        await forget();
        throw new Error(`That isn't a ${PLATFORM_INFO[platform].name} bot token.`);
    }
    // the twin key names the platform: a Telegram and a Discord bot can share digits
    const key = `${platform}:${applicationId}`;
    const twin = [...bots.values()].find((entry) => entry.stored.platform === platform && entry.stored.applicationId === applicationId);
    if (twin || adding.has(key)) {
        await forget();
        throw new Error(`${twin ? twin.stored.name : "Another bot being added"} already uses this bot. One bot can only run once.`);
    }
    if (bots.size + adding.size >= MAX_BOTS) {
        await forget();
        throw new Error(`Bot Creator runs at most ${MAX_BOTS} bots.`);
    }
    adding.add(key);
    const entry = createEntry({
        id,
        platform,
        name: PLATFORM_INFO[platform].botName,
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
    if (!token) throw new Error("No new token was given for this bot.");
    // a token for another bot would quietly turn this bot into that one
    const { platform, applicationId: expected } = entry.stored;
    const other = "That token is for a different bot. Add it as a new bot instead.";
    const named = credentialId(platform, token);
    if (!named) throw new Error(`That isn't a ${PLATFORM_INFO[platform].name} bot token.`);
    if (expected && named !== expected) throw new Error(other);
    let user: string;
    try {
        user = await entry.session.checkCredential(token);
    } catch (err) {
        throw new Error(`${PLATFORM_INFO[platform].name} refused the new token, so the saved one is kept: ${errorMessage(err)}`);
    }
    if (expected && user !== expected) throw new Error(other);
    await changing.run(async () => {
        // deleted while its platform was asked: its token isn't kept, and it doesn't come back online
        if (bots.get(entry.stored.id) !== entry) throw new Error(`${entry.stored.name} was deleted.`);
        await secretsApi.set(tokenName(entry.stored.id), token, PANEL_ID);
        entry.hasToken = true;
    });
    // the token is replaced: the login it starts can take minutes on a rate
    // limit, and how it goes is the bot's to say, on its card and its Overview
    follow(entry).catch(logFailure(`${entry.stored.name} didn't connect with its new token`));
}

/** Logs a bot that's on in again, with its saved token. */
export async function restart(entry: BotEntry): Promise<void> {
    if (!entry.stored.enabled) throw new Error(`${entry.stored.name} is turned off. Turn it on instead.`);
    await connect(entry);
}

/** Takes the bot, its token and its Blocks project away, and saves that. */
async function removeBot(entry: BotEntry): Promise<void> {
    const id = entry.stored.id;
    // deleted from another window meanwhile
    if (bots.get(id) !== entry) throw new Error(`${entry.stored.name} was deleted.`);
    entry.deleting = true;
    // each step lands before the next, so a retry picks up where a
    // failed one stopped
    let step = "stop the bot";
    try {
        await entry.session.stop();
        step = "remove its blocks from Blocks";
        if (entry.blocks) {
            await entry.blocks.remove();
            entry.blocks = null;
            entry.blocksChanged = null;
        }
        step = "delete its token";
        await secretsApi.delete(tokenName(id), PANEL_ID);
        step = "save the bot list";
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
        throw new Error(`Couldn't ${step}: ${errorMessage(err)}`);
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
