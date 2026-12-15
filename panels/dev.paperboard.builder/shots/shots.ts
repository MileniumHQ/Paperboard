// Builder's screens: the made-up Foxglove Hollow page (shots/data.ts), open
// in the editor and previewed at phone width. See packages/shotkit/README.md.
import { defineShots } from "shotkit/scenes";
import { writePanelFile } from "shotkit/seed";
import { PAGE, PAGE_ID, PAGE_NAME, PANEL, VALUES } from "./data";

export default defineShots({
    panel: PANEL,
    prepare({ dataDir }) {
        // the page as Builder's service keeps it on disk: its name, when it was made, and its document
        writePanelFile(dataDir, PANEL, `page-${PAGE_ID}.json`, { name: PAGE_NAME, created: 1, document: PAGE, values: VALUES });
    },
    scenes: {
        editor: {
            about: "A community game server's home page, open in the Builder editor",
            async go({ openPanel }) {
                const page = await openPanel();
                await page.waitForText(PAGE_NAME);
                await page.waitForText("Lantern Festival");
            },
        },
        preview: {
            about: "The same page previewed as visitors see it, at phone width",
            async go({ openPanel }) {
                const page = await openPanel();
                await page.waitForText(PAGE_NAME);
                await page.clickText("smartphone", { within: "button" });
                await page.clickText("visibility", { within: "button" });
                await page.waitForText(PAGE_NAME);
            },
        },
    },
});
