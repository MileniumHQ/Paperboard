// Drive's screens: a made-up home folder (shots/data.ts), linked as three
// folders, with Trips backed up every night, on the computer taking them;
// and two other computers beside it. See packages/shotkit/README.md.
import * as path from "node:path";
import { defineShots, type Frame, type Scene } from "shotkit/scenes";
import { writeBackups, writeHome, writePanelFile } from "shotkit/seed";
import { ago } from "shotkit/standIn";
import { COMPUTERS, COPIED, LINKED, make, OWN, RECENTS, STARRED, TRIPS_BACKED_UP, writePlaces, writeTripsAsOf } from "./data";

const PANEL = "dev.paperboard.drive";
/** the store's panel shots, 1360×1020, laid out at 907×680 */
const STORE = { frame: "panel", size: { width: 907, height: 680 }, scale: 1.5 } as const;

const scene = (about: string, go: Scene["go"], store?: number, frame: "app" | "panel" = "panel"): Scene => ({ about, go, ...(store ? { ...STORE, store, frame } : {}) });

const placeId = (place: keyof typeof LINKED | typeof OWN) => (place === OWN ? OWN : LINKED[place].id);

/** opens a place from the sidebar, and a folder in it by its path */
async function openFolder(page: Frame, place: keyof typeof LINKED, folder: string): Promise<void> {
    // a place's item is valued by "<computer>/<place>"
    await page.click(`[data-value$="/${placeId(place)}"]`);
    await page.click(`[data-path="${folder}"]`);
    await page.press("Enter");
    await page.waitFor(`[data-path^="${folder}/"]`);
}

/** the panel, with any window the scene before left open closed: a click outside one only closes it */
async function openDrive(openPanel: () => Promise<Frame>): Promise<Frame> {
    const page = await openPanel();
    if (await page.evaluate<boolean>(`doc.querySelector('[role="dialog"]') !== null`)) {
        await page.press("Escape");
        await page.until(`doc.querySelector('[role="dialog"]') === null`);
    }
    return page;
}

/** shows a folder as icons or as a list, as the view bar's buttons do (their icons read the same in every language) */
const viewAs = (page: Frame, mode: "icons" | "list") => page.clickText(mode === "icons" ? "grid_view" : "view_list");

/** every picture in sight has loaded */
const picturesLoaded = (page: Frame) =>
    page.until(`[...doc.querySelectorAll("img")].filter((img) => img.getBoundingClientRect().width > 0).every((img) => img.complete && img.naturalWidth > 0)`);

export default defineShots({
    panel: PANEL,
    computers: COMPUTERS.map(({ name, files }) => ({
        name,
        prepare({ dataDir }) {
            for (const made of files) make(path.join(dataDir, "files", PANEL, "files"), made);
        },
    })),
    async prepare({ dataDir, home }) {
        const own = path.join(dataDir, "files", PANEL, "files");
        writePlaces({
            pictures: path.join(home, LINKED.pictures.dir),
            documents: path.join(home, LINKED.documents.dir),
            music: path.join(home, LINKED.music.dir),
            drive: own,
        });
        writePanelFile(dataDir, PANEL, "places.json", { folders: Object.values(LINKED).map(({ id, dir }) => ({ id, path: path.join(home, dir) })) });
        writePanelFile(dataDir, PANEL, "recents.json", RECENTS.map(({ place, path, at }) => ({ place: placeId(place), path, at: ago(at) })));
        const trips = TRIPS_BACKED_UP;
        writePanelFile(dataDir, PANEL, "protected.json", [
            { id: trips.id, place: LINKED.pictures.id, path: trips.folder, disk: null, everyHours: 24, keep: 30, next: ago(trips.nightly[0]!) + 24 * 3_600_000, last: { at: ago(trips.nightly[0]!), error: null } },
        ]);
        await writeBackups(dataDir, {
            panelId: PANEL,
            target: trips.id,
            root: path.join(home, LINKED.pictures.dir, trips.folder),
            name: trips.folder,
            versions: [...trips.nightly.map((at) => ({ at: ago(at), label: "Scheduled" })), { at: ago(trips.byHand), label: null }].map((version) => ({ ...version, write: (dir: string) => writeTripsAsOf(dir, version.at) })),
        });
        writePanelFile(dataDir, PANEL, "starred.json", STARRED.map(({ place, path }) => ({ place: placeId(place), path })));
        const drive = (widgetId: string, size: string, x: number, y: number) => ({ id: `drive-${widgetId}`, widgetId, panelId: PANEL, size, x, y });
        // Drive's tiles on the left, and this computer at a glance beside them
        writeHome(dataDir, [
            drive("storage", "2x1", 0, 0),
            drive("drop", "2x1", 2, 0),
            drive("recents", "2x2", 0, 1),
            drive("starred", "2x2", 2, 1),
            { id: "clock", widgetId: "clock", size: "4x1", x: 4, y: 0 },
            { id: "cpu", widgetId: "cpu", size: "2x2", x: 4, y: 1 },
            { id: "memory", widgetId: "memory", size: "2x2", x: 6, y: 1 },
        ]);
    },
    scenes: {
        // first: a file opened in a later scene joins the recents at the real time
        widgets: scene("Room on your disks, recent and starred files, and a drop tile, on Home", async ({ openHome }) => {
            await openHome();
        }, 6, "app"),
        photos: scene("Your photos and files, with every computer's drives in one sidebar", async ({ openPanel }) => {
            const page = await openDrive(openPanel);
            await openFolder(page, "pictures", "Trips");
            await viewAs(page, "icons");
            await picturesLoaded(page);
        }, 1),
        preview: scene("A preview with what a file is, how big it is and where it is", async ({ openPanel }) => {
            const page = await openDrive(openPanel);
            await openFolder(page, "pictures", "Trips");
            await viewAs(page, "icons");
            await page.click(`[data-path="Trips/Northern lights.jpg"]`);
            await page.press("Enter");
            await page.waitFor(`[role="dialog"] img`);
            // the Details button is the preview's one toggle
            await page.click(`[role="dialog"] button[aria-pressed]`);
            await page.waitFor(`[role="dialog"] button[aria-pressed="true"]`);
            await picturesLoaded(page);
        }, 2),
        timeline: scene("Every computer's photos on one timeline, by the day they were taken", async ({ openPanel }) => {
            const page = await openDrive(openPanel);
            await page.click(`[data-value="photos/"]`);
            // the last of them is on another computer
            await page.waitFor(`[data-photo$="Shared/Family/Palm beach.jpg"]`);
            await page.until(`[...doc.querySelectorAll("[data-photo]")].every((one) => one.querySelector("img"))`);
            await picturesLoaded(page);
        }),
        versions: scene("Look through a folder as it was, and bring back what you need", async ({ openPanel }) => {
            const page = await openDrive(openPanel);
            await page.click(`[data-value$="/${placeId("pictures")}"]`);
            await page.click(`[data-path="Trips"]`, { button: "right" });
            await page.clickText("history", { within: '[role="menuitem"]' });
            // the photo deleted since, chosen to bring back
            await page.click(`[role="dialog"] [data-path="Harbor at dusk.jpg"]`);
            await page.waitFor(`[role="dialog"] [data-path="Harbor at dusk.jpg"][aria-selected="true"]`);
        }, 4),
        trash: scene("What you delete waits 30 days in the Trash", async ({ openPanel }) => {
            const page = await openDrive(openPanel);
            await page.click(`[data-value="trash/"]`);
            await viewAs(page, "list");
            await page.waitForText("Rough cut v1.mov");
        }, 5),
        // last: the copy holds part-way until the stage stops
        copy: scene("Drag files onto another computer to copy them there", async ({ openPanel }) => {
            const page = await openDrive(openPanel);
            // the other theme's copy is still held: cancel it so this one is alone
            await page.evaluate(`new Promise((done) => {
                const timer = setInterval(() => {
                    const held = doc.querySelectorAll('[role="status"] button');
                    for (const cancel of held) cancel.click();
                    if (held.length === 0) done(clearInterval(timer));
                }, 100);
            })`);
            // this computer's own Drive is the first of the computers
            await page.click(`[data-value$="/${OWN}"]`);
            // the view is the panel's own setting; trash leaves it on list
            await viewAs(page, "icons");
            await page.click(`[data-path="${path.dirname(COPIED.path)}"]`);
            await page.press("Enter");
            await page.click(`[data-path="${COPIED.path}"]`, { button: "right" });
            await page.clickText("content_copy", { within: '[role="menuitem"]' });
            await page.clickText(COMPUTERS[0]!.name);
            await page.waitFor(`[data-path="Camera"]`);
            // the folder's own menu: its middle is clear of its few folders
            await page.click(`[role="listbox"]`, { button: "right" });
            await page.clickText("content_paste", { within: '[role="menuitem"]' });
            // as far as the copy gets before it holds: the bar has stopped
            await page.evaluate(`new Promise((done) => {
                let last = null, since = Date.now();
                const timer = setInterval(() => {
                    const at = Number(doc.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") ?? 0);
                    if (at !== last) [last, since] = [at, Date.now()];
                    else if (at > 0 && Date.now() - since > 1500) done(clearInterval(timer));
                }, 100);
            })`);
        }, 3),
    },
});
