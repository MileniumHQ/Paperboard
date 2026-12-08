// Telegram bots, the way the page and Blocks use them: through the real
// service and daemon, against a Telegram on loopback. Adding one is the
// page's path (the token in the vault, then addBot), and its blocks run
// through the daemon as a flow's would.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { blocksApi, secretsApi } from "@mileniumhq/paperapi";
import { tokenName, type BotsServiceState } from "../src/bots";
import { commandEventId } from "../src/blocks/events";
import { TelegramSession, AUTO_ANSWER_DELAY_MS } from "../src/telegram/session";
import { GLOBAL_SCOPE } from "../src/types";
import { FIRST_RETRY_MS } from "../src/lifecycle";
import { startFakeTelegram, telegramMessage, telegramPress, telegramUser, type FakeTelegram } from "./helpers/telegram";
import { call, PANEL_ID, savedBots, startService, stopServices, storedBot } from "./helpers/service";
import { setEndpoint } from "./helpers/daemon";
import { nextEvent, stateWhere } from "./helpers/wait";

// each wait below has its own bound; a test as a whole may take longer than bun's 5 s default
setDefaultTimeout(60_000);

let telegram: FakeTelegram;
beforeAll(() => {
    telegram = startFakeTelegram();
});
afterAll(() => telegram.stop());

/** What the page does to add a bot: the token in the vault, then the call. */
async function add(id: string, token: string) {
    await secretsApi.set(tokenName(id), token, PANEL_ID);
    return call.addBot({ bot: id, platform: "telegram" });
}

/** Nothing is left of a bot that wasn't added: no token and no Blocks project. */
async function forgotten(id: string) {
    expect((await secretsApi.get(tokenName(id), PANEL_ID)).found).toBe(false);
    expect((await blocksApi.projects(PANEL_ID)).map((p) => p.id)).not.toContain(id);
}

describe("a saved Telegram bot", () => {
    afterEach(stopServices);

    test("that couldn't reach Telegram at startup tries again on its own, and comes online once Telegram is back", async () => {
        const fake = telegram.addBot({ username: "patient_bot" });
        await savedBots([{ stored: storedBot("t-patient", String(fake.id), { platform: "telegram", name: "patient_bot" }), token: fake.token }]);
        // nothing listens there: the network is down as the service starts
        await startService({ telegramApi: "http://127.0.0.1:9/", trust: [telegram.api] });
        const down = await stateWhere<BotsServiceState>(PANEL_ID, (s) => Boolean(s.bots[0]?.lastError?.includes("tries again")), "the bot to say it tries again");
        expect(down.bots[0]).toMatchObject({ connected: false });
        expect(down.bots[0]!.lastError).toStartWith("Telegram couldn't be reached, so Bot Creator tries again in 5 seconds. ");
        // Telegram is back, and no one touches the bot
        await setEndpoint("telegram", telegram.api);
        const up = await stateWhere<BotsServiceState>(PANEL_ID, (s) => s.bots[0]?.connected === true, "the bot to come online");
        expect(up.bots[0]!.lastError).toBeNull();
    });

    test("switched on twice while Telegram can't be reached waits on one retry, not two", async () => {
        const fake = telegram.addBot({ username: "twice_bot" });
        await savedBots([{ stored: storedBot("t-twice", String(fake.id), { platform: "telegram", name: "twice_bot" }), token: fake.token }]);
        await startService({ telegramApi: "http://127.0.0.1:9/", trust: [telegram.api] });
        await stateWhere<BotsServiceState>(PANEL_ID, (s) => Boolean(s.bots[0]?.lastError?.includes("tries again")), "the bot to say it tries again");
        // two windows switch it on at once: only the later login may wait to try again
        await Promise.allSettled([call.connectBot({ bot: "t-twice" }), call.connectBot({ bot: "t-twice" })]);
        await setEndpoint("telegram", telegram.api);
        await stateWhere<BotsServiceState>(PANEL_ID, (s) => s.bots[0]?.connected === true, "the bot to come online");
        // quiet: nothing to wait for; longer than a second retry would wait
        await new Promise((resolve) => setTimeout(resolve, FIRST_RETRY_MS + 1_000));
        expect(telegram.calls.filter((c) => c.method === "getMe" && c.bot === fake.id)).toHaveLength(1);
    });

    test("whose token Telegram refuses is not logged in again", async () => {
        await savedBots([{ stored: storedBot("t-refused", "123456789", { platform: "telegram", name: "refused_bot" }), token: `123456789:${"x".repeat(35)}` }]);
        const service = await startService({ telegramApi: telegram.api });
        const refused = await stateWhere<BotsServiceState>(PANEL_ID, (s) => Boolean(s.bots[0]?.lastError), "the refusal");
        expect(refused.bots[0]!.lastError).toBe("Telegram doesn't accept this bot's token. It was mistyped, reset or revoked in BotFather.");
        const logins = () => telegram.calls.filter((c) => c.method === "getMe" && c.bot === null).length;
        const before = logins();
        // quiet: nothing to wait for; longer than the first retry would wait
        await new Promise((resolve) => setTimeout(resolve, FIRST_RETRY_MS + 1_000));
        expect(logins()).toBe(before);
        expect(service.output().match(/\[BotCreator\] Telegram login failed/g)?.length).toBe(1);
    });
});

describe("adding a Telegram bot", () => {
    afterEach(stopServices);

    test("one that logs in is kept with its name and picture; a refused token and a token another program polls leave nothing", async () => {
        await savedBots([]);
        await startService({ telegramApi: telegram.api });

        await expect(add("t-refused", `123456789:${"x".repeat(35)}`)).rejects.toThrow("Telegram login failed: Telegram doesn't accept this bot's token.");
        await forgotten("t-refused");

        const busy = telegram.addBot({ username: "busy_bot" });
        busy.polling = "conflict";
        await expect(add("t-busy", busy.token)).rejects.toThrow("Another program is running this bot with the same token. Stop it, or reset the token in BotFather.");
        await forgotten("t-busy");

        const fake = telegram.addBot({ username: "paper_bot", photo: true });
        const added = await add("t-new", fake.token);
        expect(added).toMatchObject({ id: "t-new", platform: "telegram", name: "paper_bot", applicationId: String(fake.id), connected: true, hasToken: true, guildCount: 0, guilds: [] });
        // fetched by the service: the file's address carries the token
        expect(added.avatar).toStartWith("data:image/png;base64,");
        expect((await blocksApi.projects(PANEL_ID)).map((p) => p.id)).toEqual(["t-new"]);
    });
});

describe("a Telegram bot's blocks, used through the daemon", () => {
    const BOT = "t-blocks";
    const run = <T = any>(command: string, inputs: Record<string, unknown>) => blocksApi.run<T>(PANEL_ID, command, inputs, { project: BOT });
    const fake = () => telegram.addBot({ username: "blocky_bot" });
    let bot: ReturnType<typeof fake>;
    beforeAll(async () => {
        bot = fake();
        await savedBots([{ stored: storedBot(BOT, String(bot.id), { platform: "telegram", name: "blocky_bot" }), token: bot.token }]);
        await startService({ telegramApi: telegram.api });
        await stateWhere<BotsServiceState>(PANEL_ID, (s) => Boolean(s.bots[0]?.connected), "the bot to connect");
    });
    afterAll(stopServices);

    test("a command made in the panel is set in Telegram and fires its event with what followed it", async () => {
        const created = await call.createCommand({ bot: BOT, name: "roll", description: "Roll some dice", options: [] });
        expect(created).toMatchObject({ registered: true, syncError: null, triggerError: null });
        const set = await telegram.call((c) => c.method === "setMyCommands" && c.bot === bot.id, "the bot's commands");
        expect(set.body.commands).toEqual([{ command: "roll", description: "Roll some dice" }]);

        const used = nextEvent(PANEL_ID, commandEventId({ scope: GLOBAL_SCOPE, name: "roll" }), BOT);
        await used.ready;
        const someone = telegramUser("Dana");
        const update = telegramMessage(someone, "/roll@blocky_bot 2d6 for damage");
        telegram.push(bot, update);
        expect(await used.payload).toEqual({
            user: String(someone.id),
            chat: String(someone.id),
            message: { id: String(update.message.message_id), chat: String(someone.id) },
            arguments: "2d6 for damage",
        });
    });

    test("a button press no flow answers is answered for it, after its event fires", async () => {
        const pressed = nextEvent(PANEL_ID, "button-pressed", BOT);
        await pressed.ready;
        const press = telegramPress(bot, telegramUser("Sam"), "vote-yes");
        const sent = Date.now();
        telegram.push(bot, press);
        expect(await pressed.payload).toMatchObject({ "button-id": "vote-yes", press: press.callback_query.id, user: String(press.callback_query.from.id) });
        await telegram.call((c) => c.method === "answerCallbackQuery" && c.body.callback_query_id === press.callback_query.id, "the automatic answer");
        expect(Date.now() - sent).toBeGreaterThanOrEqual(AUTO_ANSWER_DELAY_MS - 100);
        // answered once: a flow's late answer says why it can't
        await expect(run("answer-button-press", { press: press.callback_query.id, alert: false })).rejects.toThrow("was already answered");
    });

    test("Send Message reaches Telegram with its buttons and gives the Message", async () => {
        const button = await blocksApi.read(PANEL_ID, "create-button", { label: "Yes", "button-id": "yes" }, { project: BOT });
        const sent = await run<{ id: string; chat: string }>("send-message", { text: "Coming tonight?", chat: "424242", format: "plain", buttons: [button] });
        expect(sent).toEqual({ id: expect.stringMatching(/^\d+$/), chat: "424242" });
        const request = await telegram.call((c) => c.method === "sendMessage" && c.body.text === "Coming tonight?", "the message");
        expect(request.body).toMatchObject({ chat_id: "424242", reply_markup: { inline_keyboard: [[{ text: "Yes", callback_data: "yes" }]] } });

        await expect(run("send-message", { text: "Hi", chat: "general", format: "plain" })).rejects.toThrow('"general" isn\'t a Telegram chat ID');
        await expect(blocksApi.read(PANEL_ID, "start-link", { payload: "has spaces" }, { project: BOT })).rejects.toThrow("can't be a start link's payload");
        expect(await blocksApi.read(PANEL_ID, "start-link", { payload: "ref_42" }, { project: BOT })).toBe("https://t.me/blocky_bot?start=ref_42");
    });
});

describe("a Telegram session", () => {
    beforeAll(() => setEndpoint("telegram", telegram.api));
    afterAll(() => setEndpoint("telegram", null));

    function session(id: string) {
        const triggers: string[] = [];
        const problems: string[] = [];
        const made = new TelegramSession(id, { emit: (trigger) => triggers.push(trigger), heard: () => {}, changed: () => {}, problem: (text) => problems.push(text) });
        return { session: made, triggers, problems };
    }

    test("started and stopped at once, nothing is left running", async () => {
        const fake = telegram.addBot({ username: "quick_bot" });
        const { session: quick, triggers } = session("t-quick");
        const starting = quick.start(fake.token);
        await quick.stop();
        await starting;
        expect(quick.status()).toEqual({ connected: false });
        expect(quick.connected()).toBe(false);
        expect(quick.connecting()).toBe(false);
        expect(triggers).toEqual([]);
        expect(telegram.waitingPolls(fake)).toBe(0);

        // stopped halfway through the login: it never starts polling
        const midway = quick.start(fake.token);
        await telegram.call((c) => c.method === "getMe" && c.bot === fake.id, "the login");
        await quick.stop();
        await midway;
        expect(quick.status()).toEqual({ connected: false });
        expect(triggers).toEqual([]);
        expect(telegram.calls.some((c) => c.bot === fake.id && c.method === "getUpdates" && c.body.timeout > 0)).toBe(false);

        // stopped once it runs: its waiting poll is let go of
        await quick.start(fake.token);
        expect(quick.connected()).toBe(true);
        await telegram.polls(fake, 1);
        await quick.stop();
        await telegram.polls(fake, 0);
        expect(quick.identity()).toBeNull();
        expect(quick.health()).toMatchObject({ connected: false, uptimeMs: 0, details: expect.arrayContaining([{ icon: "speed", label: "Latency", value: "—" }]) });
    });

    test("what was sent while the bot was off isn't fired when it starts, as Discord's isn't", async () => {
        const fake = telegram.addBot({ username: "late_bot" });
        const someone = telegramUser("Late");
        telegram.push(fake, telegramMessage(someone, "/ban yesterday"));
        telegram.push(fake, telegramPress(fake, someone, "stale"));
        const { session: late, triggers, problems } = session("t-late");
        await late.start(fake.token);
        const fresh = telegram.push(fake, telegramMessage(someone, "hello now"));
        await telegram.call((c) => c.bot === fake.id && c.method === "getUpdates" && c.body.offset > fresh, "the poll after the new message");
        expect(triggers.filter((t) => t !== "on-bot-ready")).toEqual(["message-received"]);
        // the stale press was never answered for a flow
        expect(telegram.calls.some((c) => c.bot === fake.id && c.method === "answerCallbackQuery")).toBe(false);
        await late.stop();
        expect(problems).toEqual([]);
    });
});
