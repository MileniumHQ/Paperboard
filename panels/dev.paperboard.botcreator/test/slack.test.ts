// Slack bots, the way the page and Blocks use them: through the real
// service and daemon, against a Slack on loopback. Adding one is the page's
// path (both tokens in the vault as one secret, then addBot), and its
// blocks run through the daemon as a flow's would.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { blocksApi, secretsApi } from "@mileniumhq/paperapi";
import { tokenName, type BotsServiceState } from "../src/bots";
import { commandEventId } from "../src/blocks/events";
import { slackCredential } from "../src/platforms";
import { SlackSession } from "../src/slack/session";
import { GLOBAL_SCOPE } from "../src/types";
import { startFakeSlack, type FakeSlack, type FakeSlackApp } from "./helpers/slack";
import { call, PANEL_ID, savedBots, startService, stopServices, storedBot } from "./helpers/service";
import { nextEvent, stateWhere } from "./helpers/wait";

// each wait below has its own bound; a test as a whole may take longer than bun's 5 s default
setDefaultTimeout(60_000);

let slack: FakeSlack;
beforeAll(() => {
    slack = startFakeSlack();
});
afterAll(() => slack.stop());

const credential = (app: FakeSlackApp) => slackCredential({ app: app.appToken, bot: app.botToken });

/** What the page does to add a bot: both tokens in the vault, then the call. */
async function add(id: string, secret: string) {
    await secretsApi.set(tokenName(id), secret, PANEL_ID);
    return call.addBot({ bot: id, platform: "slack" });
}

async function forgotten(id: string) {
    expect((await secretsApi.get(tokenName(id), PANEL_ID)).found).toBe(false);
    expect((await blocksApi.projects(PANEL_ID)).map((p) => p.id)).not.toContain(id);
}

describe("adding a Slack bot", () => {
    afterEach(stopServices);

    test("one that logs in is kept with its name, picture and channels; refused tokens leave nothing", async () => {
        await savedBots([]);
        await startService({ slackApi: slack.api });

        const known = slack.addApp({ name: "Paper Helper", channels: [{ id: "C0PAPER01", name: "general" }, { id: "C0PAPER02", name: "random" }] });
        const unknownBot = slackCredential({ app: known.appToken, bot: `xoxb-${"1".repeat(12)}-unknownbottoken` });
        await expect(add("s-refused", unknownBot)).rejects.toThrow("Slack login failed: Slack doesn't accept this token");
        await forgotten("s-refused");

        const other = slack.addApp({ name: "Someone Else" });
        await expect(add("s-mixed", slackCredential({ app: other.appToken, bot: known.botToken }))).rejects.toThrow("The bot token and the app-level token are for different Slack apps");
        await forgotten("s-mixed");

        const added = await add("s-new", credential(known));
        expect(added).toMatchObject({ id: "s-new", platform: "slack", name: "Paper Helper", applicationId: known.appId, connected: true, hasToken: true, guildCount: 2 });
        expect(added.guilds.map((g) => g.name)).toEqual(["general", "random"]);
        expect(added.avatar).toBe(`${new URL(slack.api).origin}/avatars/${known.botUserId}_72.png`);
        expect(slack.sockets(known)).toBe(1);
    });
});

describe("a Slack bot's blocks, used through the daemon", () => {
    const BOT = "s-blocks";
    const run = <T = any>(command: string, inputs: Record<string, unknown>) => blocksApi.run<T>(PANEL_ID, command, inputs, { project: BOT });
    let app: FakeSlackApp;
    beforeAll(async () => {
        app = slack.addApp({ name: "Blocky" });
        await savedBots([{ stored: storedBot(BOT, app.appId, { platform: "slack", name: "Blocky" }), token: credential(app) }]);
        await startService({ slackApi: slack.api });
        await stateWhere<BotsServiceState>(PANEL_ID, (s) => Boolean(s.bots[0]?.connected), "the bot to connect");
        await slack.connected(app);
    });
    afterAll(stopServices);

    test("an envelope is acknowledged at once, and a message in it fires When a Message Is Received", async () => {
        const received = nextEvent(PANEL_ID, "message-received", BOT);
        await received.ready;
        const channel = app.channels[0]!.id;
        const envelope = slack.send(app, "events_api", { team_id: app.teamId, event: { type: "message", channel, user: "U0SOMEONE1", text: "hello bot", ts: "1700000123.000200", team: app.teamId } });
        await slack.acked(envelope);
        expect(await received.payload).toEqual({ message: { id: "1700000123.000200", channel }, text: "hello bot", author: "U0SOMEONE1", channel, thread: null });
    });

    test("the bot's own join, leave and reactions are its own events, never a member's", async () => {
        const channel = app.channels[0]!.id;
        const joined = nextEvent(PANEL_ID, "member-joined", BOT);
        const added = nextEvent(PANEL_ID, "bot-added", BOT);
        const reacted = nextEvent(PANEL_ID, "reaction-added", BOT);
        const removed = nextEvent(PANEL_ID, "bot-removed", BOT);
        await Promise.all([joined.ready, added.ready, reacted.ready, removed.ready]);
        const event = (body: Record<string, unknown>) => slack.acked(slack.send(app, "events_api", { team_id: app.teamId, event: body }));

        await event({ type: "member_joined_channel", user: app.botUserId, channel, inviter: "U0SOMEONE1" });
        await event({ type: "member_joined_channel", user: "U0SOMEONE2", channel });
        expect(await added.payload).toEqual({ channel, by: "U0SOMEONE1" });
        expect(await joined.payload).toEqual({ user: "U0SOMEONE2", channel });

        const item = { type: "message", channel, ts: "1700000123.000200" };
        await event({ type: "reaction_added", user: app.botUserId, reaction: "tada", item });
        await event({ type: "reaction_added", user: "U0SOMEONE2", reaction: "eyes", item });
        expect(await reacted.payload).toMatchObject({ emoji: "eyes", user: "U0SOMEONE2" });

        await event({ type: "channel_left", channel });
        expect(await removed.payload).toEqual({ channel });
    });

    test("a command fires its event with what followed it, and Respond to Interaction answers at its response_url", async () => {
        const created = await call.createCommand({ bot: BOT, name: "standup", description: "Start the standup", options: [] });
        // Slack's API can't register commands: they're added in the app's settings
        expect(created).toMatchObject({ registered: false, syncError: null, triggerError: null });

        const used = nextEvent(PANEL_ID, commandEventId({ scope: GLOBAL_SCOPE, name: "standup" }), BOT);
        await used.ready;
        const channel = app.channels[0]!.id;
        const envelope = slack.send(app, "slash_commands", {
            command: "/standup",
            text: " today at 10 ",
            user_id: "U0SOMEONE1",
            channel_id: channel,
            team_id: app.teamId,
            trigger_id: "trigger-standup-1",
            response_url: slack.responseUrl("standup-1"),
        });
        await slack.acked(envelope);
        expect(await used.payload).toEqual({ interaction: "trigger-standup-1", user: "U0SOMEONE1", channel, arguments: "today at 10" });

        await run("respond-to-interaction", { interaction: "trigger-standup-1", text: "Standup started", ephemeral: false, replace: false });
        expect(slack.responses).toEqual([{ id: "standup-1", body: { text: "Standup started", response_type: "in_channel", replace_original: false } }]);
    });

    test("Send Message reaches Slack with its buttons and gives the Message", async () => {
        const button = await blocksApi.read(PANEL_ID, "create-button", { style: "primary", label: "Join", "action-id": "join" }, { project: BOT });
        const channel = app.channels[0]!.id;
        const sent = await run<{ id: string; channel: string }>("send-message", { text: "Standup in 5", channel: `<#${channel}|general>`, buttons: [button] });
        expect(sent).toEqual({ id: expect.stringMatching(/^\d+\.\d+$/), channel });
        const request = await slack.call((c) => c.method === "chat.postMessage" && c.body.text === "Standup in 5", "the message");
        expect(request.token).toBe(app.botToken);
        expect(request.body.blocks).toEqual([
            { type: "section", text: { type: "mrkdwn", text: "Standup in 5" } },
            { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Join" }, action_id: "join", style: "primary" }] },
        ]);
        await expect(run("send-message", { text: "Hi", channel: "general" })).rejects.toThrow('"general" isn\'t a Slack channel ID');
    });
});

describe("a Slack session", () => {
    let previous: string | undefined;
    beforeAll(() => {
        previous = process.env.BOTCREATOR_SLACK_API;
        process.env.BOTCREATOR_SLACK_API = slack.api;
    });
    afterAll(() => {
        if (previous === undefined) delete process.env.BOTCREATOR_SLACK_API;
        else process.env.BOTCREATOR_SLACK_API = previous;
    });

    function session(id: string) {
        const triggers: string[] = [];
        let changes = 0;
        const waiters = new Set<() => void>();
        const made = new SlackSession(id, {
            emit: (trigger) => triggers.push(trigger),
            heard: () => {},
            changed: () => {
                changes++;
                for (const wake of [...waiters]) wake();
            },
            problem: () => {},
        });
        const until = (accept: () => boolean, what: string) =>
            new Promise<void>((resolve, reject) => {
                const wake = () => {
                    if (!accept()) return;
                    waiters.delete(wake);
                    clearTimeout(timer);
                    resolve();
                };
                const timer = setTimeout(() => {
                    waiters.delete(wake);
                    reject(new Error(`Timed out waiting for ${what}; the session is ${JSON.stringify(made.status())} after ${changes} changes`));
                }, 20_000);
                waiters.add(wake);
                wake();
            });
        return { session: made, triggers, until };
    }

    test("started and stopped at once, nothing is left running", async () => {
        const app = slack.addApp({ name: "Quick" });
        const { session: quick, triggers } = session("s-quick");
        const starting = quick.start(credential(app));
        await quick.stop();
        await starting;
        expect(quick.status()).toEqual({ connected: false });
        expect(quick.connecting()).toBe(false);
        expect(triggers).toEqual([]);
        await slack.closed(app);
        // nothing opens one later: the stop came before Socket Mode was asked for an address
        expect(slack.calls.some((c) => c.method === "apps.connections.open" && c.token === app.appToken)).toBe(false);

        // stopped halfway through the login: it never opens Socket Mode
        const midway = quick.start(credential(app));
        await slack.call((c) => c.method === "auth.test" && c.token === app.botToken, "the login");
        await quick.stop();
        await midway;
        expect(quick.status()).toEqual({ connected: false });
        expect(triggers).toEqual([]);
        expect(slack.calls.some((c) => c.method === "apps.connections.open" && c.token === app.appToken)).toBe(false);
        expect(slack.sockets(app)).toBe(0);
    });

    test("a dropped connection marks the bot offline with why, and the reconnect marks it live", async () => {
        const app = slack.addApp({ name: "Steady" });
        const { session: steady, until } = session("s-steady");
        await steady.start(credential(app));
        await slack.connected(app);
        expect(steady.connected()).toBe(true);
        slack.drop(app);
        await until(() => !steady.connected(), "the drop");
        expect(steady.status().error).toStartWith("The connection to Slack dropped");
        await until(() => steady.connected(), "the reconnect");
        expect(steady.status()).toEqual({ connected: true });
        await steady.stop();
        await slack.closed(app);
    });

    test("Slack's routine request for a new connection is answered quietly: the bot never shows offline", async () => {
        const app = slack.addApp({ name: "Refreshed" });
        const { session: refreshed, triggers } = session("s-refreshed");
        const seen: boolean[] = [];
        await refreshed.start(credential(app));
        await slack.connected(app);
        const watching = setInterval(() => seen.push(refreshed.connected()), 5);
        slack.refresh(app);
        await slack.opened(app, 2);
        clearInterval(watching);
        expect(seen).not.toContain(false);
        expect(refreshed.status()).toEqual({ connected: true });
        expect(triggers).toEqual(["on-bot-ready"]);
        await refreshed.stop();
        await slack.closed(app);
    });

    test("an app removed from its workspace takes the bot offline and says why", async () => {
        const app = slack.addApp({ name: "Removed" });
        const { session: removed, triggers, until } = session("s-removed");
        await removed.start(credential(app));
        await slack.connected(app);
        await slack.acked(slack.send(app, "events_api", { event: { type: "app_uninstalled" } }));
        await until(() => !removed.connected(), "the removal");
        expect(removed.status()).toEqual({ connected: false, error: "The Slack app was removed from its workspace" });
        await slack.closed(app);
        expect(triggers).toEqual(["on-bot-ready", "on-connection-error"]);
    });
});
