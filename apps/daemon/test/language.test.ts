import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { TEST_TIMEOUT_MS } from "testkit/wait";
import * as fs from "node:fs";
import * as path from "node:path";
import { dataDir } from "testkit/fs";
import { startDaemon, stopDaemon } from "testkit/inproc";
import { currentLanguage, setLanguage } from "@mileniumhq/paperapi/strings";
import { keptLanguage } from "../src/core/language";

setDefaultTimeout(TEST_TIMEOUT_MS);
afterEach(async () => {
    await stopDaemon();
    setLanguage("en");
});

const PANEL = "test.language";

test("a computer speaks the language of the app that drives it, not its own system's, and keeps it for its next start", async () => {
    const dir = dataDir();
    const panelDir = path.join(dir, "panels", PANEL);
    fs.mkdirSync(panelDir, { recursive: true });
    fs.writeFileSync(path.join(panelDir, "manifest.json"), JSON.stringify({ id: PANEL, name: "Language test" }));
    const daemon = await startDaemon({ dataDir: dir });
    const local = path.join(dir, "local");
    // a computer set to French that no app has spoken to yet
    expect(keptLanguage(local, ["fr-FR"])).toBe("fr-CA");

    await (await daemon.rpc()).ok("system:language", { language: "es-419" });
    expect(currentLanguage()).toBe("es-419");
    expect(keptLanguage(local, ["fr-FR"])).toBe("es-419");

    // only the app says it: a panel can't, nor can anyone name a language Paperboard isn't written in
    await (await daemon.panelRpc(PANEL)).fail("system:language", { language: "en" });
    await (await daemon.rpc()).fail("system:language", { language: "de" });
    expect(keptLanguage(local)).toBe("es-419");
});
