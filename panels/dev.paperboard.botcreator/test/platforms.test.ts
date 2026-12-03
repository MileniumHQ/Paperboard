// What a bot's token says before its platform is asked, and how a saved
// bot names its platform: the add, the twin check and the saved list all
// stand on these.
import { describe, expect, test } from "bun:test";
import { credentialId, readSlackCredential, slackCredential } from "../src/platforms";
import { readBotsConfig } from "../src/bots";
import { GLOBAL_SCOPE } from "../src/types";

const DISCORD_APP = "123456789012345678";
const discordToken = `${Buffer.from(DISCORD_APP).toString("base64url")}.GxYz12.${"a".repeat(38)}`;
const telegramToken = `7012345678:AAH${"b".repeat(32)}`;
const slackApp = "xapp-1-A0123ABCDEF-1234567890123-" + "c".repeat(64);
const slackBot = "xoxb-1234567890-1234567890123-" + "d".repeat(24);

describe("a token names its bot", () => {
    test("each platform reads its own tokens, and no other platform's", () => {
        expect(credentialId("discord", discordToken)).toBe(DISCORD_APP);
        expect(credentialId("telegram", telegramToken)).toBe("7012345678");
        expect(credentialId("slack", slackCredential({ app: slackApp, bot: slackBot }))).toBe("A0123ABCDEF");

        expect(credentialId("discord", telegramToken)).toBeNull();
        expect(credentialId("telegram", discordToken)).toBeNull();
        expect(credentialId("slack", discordToken)).toBeNull();
        expect(credentialId("discord", "two.parts")).toBeNull();
    });

    test("Slack's two tokens are each checked, in the order they are asked for", () => {
        // the bot token where the app token goes is the mistake people make
        expect(() => readSlackCredential(slackCredential({ app: slackBot, bot: slackApp }))).toThrow("isn't a Slack app-level token");
        expect(() => readSlackCredential(slackCredential({ app: slackApp, bot: "xoxp-user-token-not-a-bot" }))).toThrow("isn't a Slack bot token");
        expect(() => readSlackCredential("not json")).toThrow("The saved Slack tokens are damaged");
    });
});

describe("a saved bot's platform", () => {
    const command = { id: "c-ping", name: "ping", description: "Answers", scope: GLOBAL_SCOPE, options: [], userInstall: false };

    test("a bot saved before Telegram and Slack is a Discord bot", () => {
        const read = readBotsConfig({ version: 2, bots: [{ id: "b-old", name: "Old", commands: [command] }] });
        expect(read.kind === "bots" && read.config.bots[0].platform).toBe("discord");
    });

    test("a platform this Bot Creator doesn't know refuses the list instead of running the bot as another", () => {
        expect(() => readBotsConfig({ version: 3, bots: [{ id: "b-new", platform: "matrix", commands: [] }] })).toThrow('is for "matrix"');
    });

    test("a Telegram or Slack command with a server or parameters is damaged", () => {
        const scoped = { ...command, scope: "123456789012345678" };
        expect(() => readBotsConfig({ version: 3, bots: [{ id: "b-tg", platform: "telegram", commands: [scoped] }] })).toThrow("Telegram commands have no server");
        const hyphen = { ...command, name: "say-hi" };
        expect(() => readBotsConfig({ version: 3, bots: [{ id: "b-tg", platform: "telegram", commands: [hyphen] }] })).toThrow("letters, numbers and underscores");
        expect(readBotsConfig({ version: 3, bots: [{ id: "b-sl", platform: "slack", commands: [hyphen] }] }).kind).toBe("bots");
    });
});
