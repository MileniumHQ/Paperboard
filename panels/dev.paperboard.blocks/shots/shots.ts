// Blocks' screens: made-up projects (shots/data.ts) whose flows use Blocks'
// own blocks and those of the panels beside it, which are seeded as their own
// shots seed them. See packages/shotkit/README.md.
import { defineShots, type Frame, type Scene, type StagePrep } from "shotkit/scenes";
import { writePanelFile } from "shotkit/seed";
import { PROJECTS, projectData, projectFlows, projectIndex } from "./data";

const PANEL = "dev.paperboard.blocks";
/** the store's panel shots, 1360×1020, laid out at 907×680 */
const STORE = { frame: "panel", size: { width: 907, height: 680 }, scale: 1.5 } as const;

const scene = (about: string, go: Scene["go"], store: number): Scene => ({ about, go, ...STORE, store });

/** the canvas has drawn its blocks: the Library's own, drawn first, don't count */
const drawn = (page: Frame) => page.until(`[...doc.querySelectorAll(".blocklyBlockCanvas .blocklyBlock")].some((block) => !block.closest(".blocklyFlyout"))`);

/** opens a project from the project list, by its made-up name, once its flows are drawn */
async function openProject(page: Frame, name: string): Promise<void> {
    await page.clickText(name);
    await drawn(page);
}

/** back to the project list, from a project: the app's breadcrumb, around the panel */
const allProjects = (app: Frame) => app.clickText("arrow_back");

/** runs the open project's "When Run is clicked" flows on a clear console, and waits for it to show `line` */
async function run(page: Frame, line: string): Promise<void> {
    // the other theme's run left its lines; the console shows only once it has some
    await page.evaluate(`[...doc.querySelectorAll("button")].find((button) => button.textContent.trim() === "delete_sweep")?.click()`);
    await page.until(`!doc.body.innerText.includes(${JSON.stringify(line)})`);
    await page.clickText("play_arrow", { within: "button" });
    await page.waitForText(line);
}

export default defineShots({
    panel: PANEL,
    // the bots, saved commands and game server the flows use
    alongside: ["dev.paperboard.botcreator", "dev.paperboard.terminal", "dev.paperboard.gameserver"],
    prepare({ dataDir }: StagePrep) {
        writePanelFile(dataDir, PANEL, "projects.json", projectIndex());
        for (const project of PROJECTS) {
            writePanelFile(dataDir, PANEL, `projects/${project.id}.json`, projectFlows(project));
            const data = projectData(project);
            if (data) writePanelFile(dataDir, PANEL, `data/${project.id}.json`, data);
        }
    },
    scenes: {
        server: scene("Welcome players, and restart the server every night at 04:00", async ({ openPanel }) => {
            const page = await openPanel();
            await openProject(page, "Block Builders SMP");
        }, 1),
        templates: scene("Start from a ready-made flow, on any of your computers", async ({ openPanel }) => {
            const page = await openPanel();
            await page.clickText("add");
            await page.until(`doc.querySelector('[role="dialog"] input[type="radio"]:checked')`);
        }, 2),
        library: scene("The Library, with blocks from every panel", async ({ openPanel }) => {
            const page = await openPanel();
            // a short flow, so the canvas shows all of it beside the Library
            await openProject(page, "Photo backup");
            await page.clickText("menu_open");
            await page.waitFor(".blocklyFlyout .blocklyDraggable");
        }, 3),
        data: scene("Data keeps counts and values between runs", async ({ openPanel }) => {
            const page = await openPanel();
            await openProject(page, "Visit counter");
            await run(page, "Visits so far: 128");
        }, 4),
        console: scene("Run a flow and read its console", async ({ openPanel }) => {
            const page = await openPanel();
            await openProject(page, "Morning report");
            await run(page, "Doodle is turned off");
        }, 5),
        projects: scene("Projects, each with a preview of its flows", async ({ app, openPanel }) => {
            const page = await openPanel();
            // a project draws its miniature the first time it opens
            for (const project of PROJECTS) {
                await openProject(page, project.name);
                await allProjects(app);
            }
            await page.until(`doc.querySelectorAll("svg path").length > ${PROJECTS.length}`);
        }, 6),
    },
});
