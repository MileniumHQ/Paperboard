import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { terminalApi } from "@mileniumhq/paperapi";
import { clearWorkloads } from "../helpers/crane";
import { panelFiles, runBlock, startService, stopServices } from "../helpers/service";
import { within } from "../helpers/wait";

setDefaultTimeout(60_000);

afterEach(async () => {
    await stopServices();
    await clearWorkloads();
});

// Windows' console speaks an OEM code page (437) unless told otherwise, and
// PowerShell's line editor draws what is typed in it: text it can't hold
// came back as "?" while the command still ran on the real text.
describe("what is typed is what a Windows PowerShell tab shows", () => {
    if (process.platform !== "win32") return;

    // the computer's default shell there is Windows PowerShell
    test("text outside the console's code page is drawn as typed", async () => {
        await panelFiles({ "tabs.json": { tabs: [{ id: "tab1", label: "PowerShell" }], activeTabId: "tab1" } });
        await startService();
        let output = "";
        let wake = () => {};
        const off = terminalApi.onData("tab1", (data) => {
            // the text as drawn, without the escapes that color and place it
            output += data.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "");
            wake();
        });
        try {
            await runBlock("type-in-tab", { tab: "tab1", text: "echo 'привет-41'\r" });
            await within(
                "the tab to answer the command",
                new Promise<void>((resolve) => {
                    wake = () => {
                        // the command's own output line, after the line that was typed
                        if (output.split("привет-41").length > 2) resolve();
                    };
                    wake();
                }),
                30_000,
                () => `tab1 printed: ${JSON.stringify(output)}`,
            );
            expect(output).not.toContain("??????");
        } finally {
            off();
        }
    });
});
