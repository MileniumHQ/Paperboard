import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { waitFor } from "testkit/wait";
import { clearWorkloads } from "./helpers/crane";
import { panelBrowser, servePanel } from "./helpers/browser";
import { call, panelFiles, startService, stopServices } from "./helpers/service";

setDefaultTimeout(90_000);

const browser = panelBrowser();

afterEach(async () => {
    await stopServices();
    await clearWorkloads();
});

const TABS = { tabs: [{ id: "tab1", label: "One" }], activeTabId: "tab1" };
const rows = `[...document.querySelectorAll(".xterm-rows > div")].map((row) => row.innerText.trim())`;
const screenShows = (text: string) => `(document.querySelector(".xterm-rows")?.innerText ?? "").includes(${JSON.stringify(text)})`;
const textarea = `document.querySelector(".xterm-helper-textarea")`;

// A program asks the terminal things (vim asks what it is and what colors it
// has), and the terminal answers into the shell's input. Shown again later,
// the old questions are history: answering them would type into the shell.
describe("a screen shown again", () => {
    test("doesn't answer the questions in its history", async () => {
        await panelFiles({ "tabs.json": TABS });
        await startService();
        const served = await servePanel();
        const go = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pb-replay-")), "go");
        let page = await browser.open(served.url);
        try {
            await page.waitFor(screenShows("$"), "the prompt");
            // the question is asked once no screen is open, so only the history holds it;
            // then the shell reads the first key that reaches it
            await page.evaluate(`${textarea}.focus()`);
            await page.insertText(`until [ -e '${go}' ]; do sleep 0.1; done; printf '\\033[c'; echo asked-$((2*4)); stty -icanon -echo; od -An -c -N 1; stty icanon echo; echo end-$((6*7))`);
            await page.press("Enter");
            await page.waitFor(screenShows("until"), "the command to be typed");
            await page.close();
            fs.writeFileSync(go, "");
            await waitFor("the question to be in the history", async () =>
                (await call.openTab({ id: "tab1" })).some((run: { text: string }) => run.text.includes("\x1b[c")),
            );

            page = await browser.open(served.url);
            await page.waitFor(screenShows("asked-8"), "the history to be written back");
            await page.evaluate(`${textarea}.focus()`);
            await page.insertText("z");
            await page.waitFor(screenShows("end-42"), "the shell to read a key");
            // the first key the shell read is the one typed, not an answer to the old question
            expect(await page.evaluate<string[]>(rows)).toContain("z");
            expect(page.exceptions).toEqual([]);
        } finally {
            await page.close();
            served.stop();
            fs.rmSync(path.dirname(go), { recursive: true, force: true });
        }
    });
});
