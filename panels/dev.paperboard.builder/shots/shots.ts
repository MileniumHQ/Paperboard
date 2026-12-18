// Builder's screens: the made-up sites on the home screen, then Foxglove
// Hollow's home page (shots/data.ts) open in the editor and previewed at
// phone width. See packages/shotkit/README.md.
import { defineShots } from "shotkit/scenes";
import { writePanelFile } from "shotkit/seed";
import { PANEL, SITE_NAME, sites } from "./data";

export default defineShots({
    panel: PANEL,
    prepare({ dataDir }) {
        // each site as Builder's service keeps it on disk
        for (const [id, site] of Object.entries(sites())) writePanelFile(dataDir, PANEL, `site-${id}.json`, site);
    },
    scenes: {
        home: {
            about: "Builder's sites, the most recently edited first",
            async go({ openPanel }) {
                const page = await openPanel();
                await page.waitForText(SITE_NAME);
                await page.waitForText("Mossbell's builds");
            },
        },
        editor: {
            about: "A community game server's home page, open in the Builder editor",
            async go({ openPanel }) {
                const page = await openPanel();
                await page.clickText(SITE_NAME);
                await page.waitForText("This week");
            },
        },
        preview: {
            about: "The same page previewed as visitors see it, at phone width",
            async go({ openPanel }) {
                const page = await openPanel();
                await page.clickText(SITE_NAME);
                await page.waitForText("This week");
                await page.clickText("smartphone", { within: "button" });
                await page.clickText("visibility", { within: "button" });
                await page.waitForText(SITE_NAME);
            },
        },
    },
});
