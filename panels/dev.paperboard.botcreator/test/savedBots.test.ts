// What the service saves is what a person has: the bot from before several
// bots moves into the list token and commands alone, a saved list it can't
// read is left as it is, and a switch whose save failed goes back.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage, secretsApi } from "@mileniumhq/paperapi";
import { LEGACY_TOKEN_NAME, tokenName, type BotsServiceState } from "../src/bots";
import { GLOBAL_SCOPE } from "../src/types";
import { testDaemon } from "./helpers/daemon";
import { guild, startFakeDiscord, type FakeDiscord } from "./helpers/discord";
import { call, PANEL_ID, savedBots, startService, stopServices, storedBot } from "./helpers/service";
import { stateWhere } from "./helpers/wait";

// each wait below has its own bound; a test as a whole may take longer than bun's 5 s default
setDefaultTimeout(60_000);

let discord: FakeDiscord;
beforeAll(() => {
    discord = startFakeDiscord();
});
afterAll(() => discord.stop());
afterEach(stopServices);

const configFile = async () => path.join((await testDaemon()).dataDir, "configs", `${PANEL_ID}.json`);
const command = (name: string) => ({ id: `c-${name}`, name, description: `The ${name} command`, scope: GLOBAL_SCOPE, options: [], userInstall: false });

describe("the saved bots", () => {
    test("the bot from before several bots becomes the first bot, with its token and commands, and the old token goes", async () => {
        const fake = discord.addBot({ username: "Old Timer", guilds: [guild("Home")] });
        const file = await configFile();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ configured: true, applicationId: fake.appId, commands: [command("ping")], theme: "kept" }));
        await secretsApi.set(LEGACY_TOKEN_NAME, fake.token, PANEL_ID);

        await startService({ discordApi: discord.api });
        const state = await stateWhere<BotsServiceState>(PANEL_ID, (s) => Boolean(s.bots[0]?.connected), "the moved bot to connect");
        expect(state.bots).toHaveLength(1);
        const [bot] = state.bots;
        expect(bot).toMatchObject({ name: "Old Timer", applicationId: fake.appId, enabled: true, hasToken: true });
        expect(bot.commands.map((c) => c.name)).toEqual(["ping"]);

        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        expect(saved).toMatchObject({ version: 3, theme: "kept", bots: [{ id: bot.id, applicationId: fake.appId, commands: [{ id: "c-ping", name: "ping" }] }] });
        expect(saved.configured).toBeUndefined();
        expect(await secretsApi.get(tokenName(bot.id), PANEL_ID)).toMatchObject({ found: true, value: fake.token });
        expect((await secretsApi.get(LEGACY_TOKEN_NAME, PANEL_ID)).found).toBe(false);
    });

    test("a move whose save fails leaves no copy of the token behind, and the next start moves it once", async () => {
        const fake = discord.addBot({ username: "Mover" });
        const file = await configFile();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ configured: true, applicationId: fake.appId, commands: [] }));
        await secretsApi.set(LEGACY_TOKEN_NAME, fake.token, PANEL_ID);
        // the tokens earlier tests left in the suite's vault
        const others = (await secretsApi.list(PANEL_ID)).filter((name) => name !== LEGACY_TOKEN_NAME);
        const tokens = async () => (await secretsApi.list(PANEL_ID)).filter((name) => !others.includes(name));

        fs.chmodSync(path.dirname(file), 0o555);
        try {
            const service = await startService({ discordApi: discord.api });
            const state = await stateWhere<BotsServiceState>(PANEL_ID, (s) => Boolean(s.botsError), "the failed move");
            expect(state.botsError).toContain("Could not save the bots");
            expect(state.bots).toEqual([]);
            await service.stop();
        } finally {
            fs.chmodSync(path.dirname(file), 0o755);
        }
        expect(await tokens()).toEqual([LEGACY_TOKEN_NAME]);

        await startService({ discordApi: discord.api });
        const [bot] = (await stateWhere<BotsServiceState>(PANEL_ID, (s) => s.bots.length === 1, "the moved bot")).bots;
        expect(await tokens()).toEqual([tokenName(bot.id)]);
    });

    test("a saved command that is damaged refuses the saved bots, which are never written over", async () => {
        const fake = discord.addBot({ username: "Damaged" });
        await savedBots([{ stored: storedBot("b-damaged", fake.appId, { commands: [command("ping"), { ...command("ping"), id: "c-again" }] }), token: fake.token }]);
        const file = await configFile();
        const before = fs.readFileSync(file, "utf8");

        await startService({ discordApi: discord.api });
        const state = await stateWhere<BotsServiceState>(PANEL_ID, (s) => Boolean(s.botsError), "the refusal");
        expect(state.botsError).toContain("bot 1 in the saved list: saved command 2 (/ping) is damaged: /ping is saved twice");
        expect(state.bots).toEqual([]);
        await expect(call.disconnectBot({ bot: "b-damaged" })).rejects.toThrow("Bot Creator couldn't read its saved bots, so nothing is changed");
        expect(fs.readFileSync(file, "utf8")).toBe(before);
    });

    test("a switch whose save failed goes back, and the next save keeps the bot as it was", async () => {
        const fake = discord.addBot({ username: "Steady" });
        await savedBots([{ stored: storedBot("b-steady", fake.appId), token: fake.token }]);
        await startService({ discordApi: discord.api });
        await stateWhere<BotsServiceState>(PANEL_ID, (s) => Boolean(s.bots[0]?.connected), "the bot to connect");
        const file = await configFile();

        fs.chmodSync(path.dirname(file), 0o555);
        try {
            // flipped back while the first save is still failing: each goes back to what the one before left saved
            const [off] = await Promise.allSettled([call.disconnectBot({ bot: "b-steady" }), call.connectBot({ bot: "b-steady" })]);
            expect(off.status === "rejected" && errorMessage(off.reason)).toContain("Could not save the bots");
        } finally {
            fs.chmodSync(path.dirname(file), 0o755);
        }
        // the next announcement and the next save both say what is saved: on
        await call.createCommand({ bot: "b-steady", name: "ping", description: "Answers pong", options: [] });
        const state = await stateWhere<BotsServiceState>(PANEL_ID, () => true, "the bots");
        expect(state.bots[0]).toMatchObject({ enabled: true, connected: true });
        expect(JSON.parse(fs.readFileSync(file, "utf8")).bots[0].enabled).toBe(true);
    });
});

describe("stopping the service", () => {
    test("a save still on its way when Paperboard stops the service lands before it exits", async () => {
        const fake = discord.addBot({ username: "Late Saver" });
        await savedBots([{ stored: storedBot("b-late-saver", fake.appId, { enabled: false }), token: fake.token }]);
        const service = await startService({ discordApi: discord.api, entry: path.join(import.meta.dir, "fixtures/heldSave.ts") });
        // the page's switch: the service saves the bot on, and is stopped mid-save
        // (the call itself ends with the service, whichever way: the switch's save is what's checked)
        const switched = call.connectBot({ bot: "b-late-saver" }).then(() => undefined, () => undefined);
        await service.heard("test:saving");
        await service.stop();
        expect(JSON.parse(fs.readFileSync(await configFile(), "utf8")).bots).toMatchObject([{ id: "b-late-saver", enabled: true }]);
        await switched;
    });
});
