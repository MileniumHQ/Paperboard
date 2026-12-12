// Terminal's screens: real shells on a made-up home folder (shots/data.ts),
// on the computer taking them. See packages/shotkit/README.md.
import * as fs from "node:fs";
import * as path from "node:path";
import { defineShots, type Frame, type Scene } from "shotkit/scenes";
import { writeHome, writePanelFile, writeShared } from "shotkit/seed";
import { BASHRC, minecraftLog, NOTES, savedCommandsFile, sharedCommands, TABS, tabsFile, writeLantern } from "./data";

const PANEL = "dev.paperboard.terminal";
/** the store's panel shots, 1360×1020, laid out at 907×680 */
const STORE = { frame: "panel", size: { width: 907, height: 680 }, scale: 1.5 } as const;

/** clicks the tab whose session is `id`, and waits until it is in front (a split tab puts the shell last used in it in front, either of its two) */
async function showTab(page: Frame, id: string): Promise<void> {
    // an item is valued by "<computer>/<session>", and its radio is checked once its shell is in front
    await page.click(`[data-value$="/${id}"]`);
    const ids = id === TABS.lantern ? [TABS.lantern, TABS.lanternRight] : [id];
    await page.until(ids.map((one) => `doc.querySelector('[data-value$="/${one}"] input:checked')`).join(" || "));
}

/** gives the focus to the shown shell `which` (0 is the left one of a split) */
async function focus(page: Frame, which = 0): Promise<void> {
    // the shells shown, left to right, once the tab just chosen has drawn its own
    await page.evaluate(`(async () => {
        const deadline = Date.now() + 10000;
        for (;;) {
            for (const el of doc.querySelectorAll("[data-shot]")) delete el.dataset.shot;
            const shown = [...doc.querySelectorAll(".xterm")].filter((el) => el.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
            shown.forEach((el, i) => (el.dataset.shot = "shell-" + i));
            if (shown.length > ${which}) return;
            if (Date.now() > deadline) throw new Error("No shell ${which} is shown; " + shown.length + " are");
            await new Promise((r) => setTimeout(r, 50));
        }
    })()`);
    await page.click(`[data-shot="shell-${which}"] .xterm-screen`);
}

/** runs `line` in the shown shell `which`, on a cleared screen */
async function run(page: Frame, line: string, which = 0): Promise<void> {
    await focus(page, which);
    await page.press("Control+l");
    await page.keys(`${line}\n`);
}

/** whether the tab of session `id` is running `program`, from its title */
function running(page: Frame, id: string, program: string): Promise<boolean> {
    return page.evaluate(`doc.querySelector('[data-value$="/${id}"]')?.textContent.includes(${JSON.stringify(program)}) ?? false`);
}

/** resolves once the shown shell `which` is back at its prompt (its last line ends in "$"), its command done */
async function done(page: Frame, which = 0): Promise<void> {
    await page.evaluate(`(async () => {
        const deadline = Date.now() + 10000;
        const last = () => [...doc.querySelectorAll('[data-shot="shell-${which}"] .xterm-rows > div')].map((row) => row.textContent.trimEnd()).filter(Boolean).at(-1) ?? "";
        // the prompt was there before the command too: wait for it to have run first
        await new Promise((r) => setTimeout(r, 300));
        while (!last().endsWith("$")) {
            if (Date.now() > deadline) throw new Error("Shell ${which} never came back to its prompt; its last line is " + JSON.stringify(last()));
            await new Promise((r) => setTimeout(r, 50));
        }
    })()`);
}

/** every tab running what it shows in the store, back on the split lantern tab */
async function fillTabs(page: Frame): Promise<void> {
    // a shell is drawn (the others, in tabs behind it, have no size)
    await page.until(`[...doc.querySelectorAll(".xterm-screen")].some((el) => el.getBoundingClientRect().width > 0)`);
    // the stage's shells live on from one scene to the next, and so does what they show
    if ((await running(page, TABS.top, "htop")) && (await running(page, TABS.minecraft, "tail"))) {
        await showTab(page, TABS.lantern);
        return;
    }
    await showTab(page, TABS.top);
    await run(page, "htop");
    await showTab(page, TABS.minecraft);
    await run(page, "tail -n 40 -f logs/latest.log");
    await showTab(page, TABS.notes);
    await run(page, "cat todo.md");
    await showTab(page, TABS.lantern);
    await run(page, `git show ":/one build per burst"`, 1);
    await done(page, 1);
    await run(page, "git log --graph --oneline -14");
    await done(page, 0);
}

/** xterm's scrollbar shows for a moment after its screen scrolls, then fades */
const SCROLLBAR_FADE_MS = 1500;

const scene = (about: string, go: Scene["go"], store?: number): Scene => ({ about, go, ...(store ? { ...STORE, store } : {}) });

export default defineShots({
    panel: PANEL,
    prepare({ dataDir, home }) {
        fs.writeFileSync(path.join(home, ".bashrc"), BASHRC);
        fs.writeFileSync(path.join(home, ".bash_profile"), "[ -f ~/.bashrc ] && . ~/.bashrc\n");
        writeLantern(home);
        fs.mkdirSync(path.join(home, "servers/minecraft/logs"), { recursive: true });
        fs.writeFileSync(path.join(home, "servers/minecraft/logs/latest.log"), minecraftLog());
        fs.mkdirSync(path.join(home, "notes"));
        fs.writeFileSync(path.join(home, "notes/todo.md"), NOTES);
        writePanelFile(dataDir, PANEL, "tabs.json", tabsFile(home));
        writePanelFile(dataDir, PANEL, "saved-commands.json", savedCommandsFile());
        writeShared(dataDir, PANEL, { commands: sharedCommands() });
        const pinned = (command: string, x: number, y: number) => ({ id: `pinned-${command.slice(4)}`, widgetId: "pinned-command", panelId: PANEL, size: "2x1", x, y, options: { command } });
        // this computer at a glance on the left, as a new Home has it, and the commands pinned beside it
        writeHome(dataDir, [
            { id: "clock", widgetId: "clock", size: "4x1", x: 0, y: 0 },
            { id: "cpu", widgetId: "cpu", size: "2x2", x: 0, y: 1 },
            { id: "memory", widgetId: "memory", size: "2x2", x: 2, y: 1 },
            pinned("cmd_deploy", 4, 0),
            pinned("cmd_photos", 6, 0),
            pinned("cmd_update", 4, 1),
            pinned("cmd_jellyfin", 6, 1),
            pinned("cmd_minecraft", 4, 2),
            { id: "disk", widgetId: "disk", size: "2x1", x: 6, y: 2 },
        ]);
    },
    scenes: {
        tabs: scene("Two shells side by side, with tabs from every computer", async ({ openPanel, pause }) => {
            await fillTabs(await openPanel());
            await pause(SCROLLBAR_FADE_MS);
        }, 1),
        "saved-menu": scene("Saved commands, one click from the tab bar, with how each last run went", async ({ openPanel }) => {
            const page = await openPanel();
            await fillTabs(page);
            // the Saved commands button's icon: its name reads the same in every language
            await page.clickText("bookmarks");
            await page.waitForText("Deploy site");
        }, 2),
        "saved-manage": scene("Managing saved commands, with each run's exit code and output", async ({ openPanel }) => {
            const page = await openPanel();
            await fillTabs(page);
            await page.clickText("bookmarks");
            await page.click(`[data-context-item="manage-saved-commands"]`);
            await page.waitForText("Deployed to lantern.example.com");
        }, 3),
        find: scene("Search everything a terminal has printed", async ({ openPanel, pause }) => {
            const page = await openPanel();
            await fillTabs(page);
            await showTab(page, TABS.minecraft);
            await focus(page);
            await page.press("Control+Shift+F");
            await page.type("input[placeholder]", "joined");
            await pause(SCROLLBAR_FADE_MS);
        }, 4),
        widgets: { ...scene("Saved commands pinned to Home", async ({ openHome }) => {
            await openHome();
        }, 5), frame: "app" },
    },
});
