// Bot Creator's screens, on the made-up bots of shots/data.ts. See
// packages/shotkit/README.md.
import * as fs from "node:fs";
import * as path from "node:path";
import { defineShots, type Frame, type Scene } from "shotkit/scenes";
import { writeHome } from "shotkit/seed";
import { BLOCK_BUILDERS_MINECRAFT, BOTS, GUILDS, SAVED_PICTURES } from "./data";

const PANEL = "dev.paperboard.botcreator";
/**
 * the store's panel shots, all 1360×1020: a wide one lays the panel out at
 * 907×680 to fit more in, a close one at 680×510 to read a single bot
 */
const STORE = {
    wide: { frame: "panel", size: { width: 907, height: 680 }, scale: 1.5 },
    close: { frame: "panel", size: { width: 680, height: 510 }, scale: 2 },
} as const;

/** opens the bot `name` from the list of bots, at the page `page` of its menu */
async function openBot(bots: Frame, name: string, page = "overview"): Promise<void> {
    await bots.clickText(name);
    await bots.click(`[data-value="${page}"]`);
}

const scene = (about: string, go: Scene["go"], store?: { n: number; as: keyof typeof STORE }, frame: "app" | "panel" = "panel"): Scene => ({
    about,
    go,
    ...(store ? { ...STORE[store.as], store: store.n, frame } : {}),
});

export default defineShots({
    panel: PANEL,
    // the Blocks project that answers Standup's /standup
    alongside: ["dev.paperboard.blocks"],
    prepare({ dataDir }) {
        const art = (file: string) => `data:image/png;base64,${fs.readFileSync(path.join(import.meta.dir, "art", file)).toString("base64")}`;
        const bots = BOTS.map((bot) => (SAVED_PICTURES[bot.id] ? { ...bot, avatar: art(SAVED_PICTURES[bot.id]!) } : bot));
        fs.mkdirSync(path.join(dataDir, "configs"), { recursive: true });
        fs.writeFileSync(path.join(dataDir, "configs", `${PANEL}.json`), JSON.stringify({ version: 3, bots }));
        const tile = (id: string, widgetId: string, size: string, x: number, y: number, bot: string) => ({ id, widgetId, panelId: PANEL, size, x, y, options: { bot } });
        // the time over Arcade's last day of commands, and three bots beside it
        writeHome(dataDir, [
            { id: "clock", widgetId: "clock", size: "4x1", x: 0, y: 0 },
            tile("activity-arcade", "command-activity", "2x2", 0, 1, "b-arcade7f21c0"),
            tile("status-arcade", "bot-status", "2x1", 2, 1, "b-arcade7f21c0"),
            tile("status-standup", "bot-status", "2x1", 4, 1, "b-standup51d8b"),
            tile("status-quillbot", "bot-status", "2x1", 2, 2, "b-quill3a90e4"),
        ]);
    },
    scenes: {
        bots: scene("Bots for Discord, Telegram and Slack, each with its own commands", async ({ openPanel }) => {
            const page = await openPanel();
            await page.waitForText("Shipit");
        }, { n: 1, as: "wide" }),
        overview: scene("A bot's health and the latest messages it heard", async ({ openPanel }) => {
            const page = await openPanel();
            await openBot(page, "Arcade");
            await page.waitForText("KatPilot");
        }, { n: 2, as: "close" }),
        commands: scene("Commands a Telegram bot lists in its menu", async ({ openPanel }) => {
            const page = await openPanel();
            await openBot(page, "Quillbot", "commands");
            await page.waitForText("/help");
        }, { n: 3, as: "close" }),
        server: scene("A Discord server's roles, finding members and sending a message", async ({ openPanel }) => {
            const page = await openPanel();
            await openBot(page, "Arcade", "servers");
            await page.clickText(GUILDS.blockBuilders.name);
            await page.waitForText("Night Owl");
            // the member search and the message are the page's only two fields with a placeholder, in that order
            await page.evaluate(`(() => { const [search, message] = doc.querySelectorAll("input[placeholder]"); search.dataset.shot = "search"; message.dataset.shot = "message"; })()`);
            await page.type(`[data-shot="search"]`, "sh", true);
            await page.waitForText("Shade");
            // the channel menu, the one beside its hidden field, then #minecraft in it
            await page.click(`[name="testChannel"] + button`);
            await page.click(`[data-select-value="${BLOCK_BUILDERS_MINECRAFT}"]`);
            await page.type(`[data-shot="message"]`, "Server restart at 04:00 tonight, save your builds!");
            await page.evaluate(`doc.activeElement.blur()`);
            await page.scroll("html", "bottom");
        }, { n: 4, as: "wide" }),
        blocks: scene("A Slack command answered with buttons, built in Blocks", async ({ openPanel }) => {
            const page = await openPanel("dev.paperboard.blocks");
            await page.clickText("Daily standup");
            await page.until(`[...doc.querySelectorAll(".blocklyBlockCanvas .blocklyBlock")].some((block) => !block.closest(".blocklyFlyout"))`);
            // a step out, so both stacks fit side by side in every language:
            // French blocks are the widest (the zoom-out button's icon)
            await page.clickText("remove", { within: "button" });
        }, { n: 5, as: "wide" }),
        home: scene("Your bot's status and command activity on Home", async ({ openHome }) => {
            await openHome();
        }, { n: 6, as: "wide" }, "app"),
        invite: scene("Inviting a Discord bot to a server", async ({ openPanel }) => {
            const page = await openPanel();
            await openBot(page, "Arcade", "invite");
        }),
        configuration: scene("A bot's configuration", async ({ openPanel }) => {
            const page = await openPanel();
            await openBot(page, "Standup", "config");
        }),
        "new-bot": scene("Picking a platform for a new bot", async ({ openPanel }) => {
            const page = await openPanel();
            await page.waitForText("Shipit");
            // the New bot button's icon: its name reads the same in every language
            await page.clickText("add");
            await page.waitForText("Telegram");
        }),
    },
});
