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

test("a computer speaks the language of the app that drives it, not its own system's, lists its panels in it, and keeps it for its next start", async () => {
    const dir = dataDir();
    const panelDir = path.join(dir, "panels", PANEL);
    fs.mkdirSync(panelDir, { recursive: true });
    fs.writeFileSync(path.join(panelDir, "manifest.json"), JSON.stringify({
        id: PANEL,
        name: "Language test",
        widgets: [{ id: "status", name: "Status", sizes: ["2x1"] }],
        languages: { "es-419": { name: "Prueba de idioma", widgets: { status: { name: "Estado" } } } },
    }));
    const daemon = await startDaemon({ dataDir: dir });
    const local = path.join(dir, "local");
    // a computer set to French that no app has spoken to yet
    expect(keptLanguage(local, ["fr-FR"])).toBe("fr-CA");

    const app = await daemon.rpc();
    const listed = async () => ((await app.ok("panel:list")).panels as Array<{ id: string; name: string; widgets?: Array<{ name: string }> }>).find((p) => p.id === PANEL)!;
    expect((await listed()).name).toBe("Language test");
    await app.ok("events:subscribe", { events: ["panels:changed"] });
    const relisted = app.upcoming((frame) => frame?.type === "event" && frame.event === "panels:changed", undefined, "the panels listed again");
    await app.ok("system:language", { language: "es-419" });
    expect(currentLanguage()).toBe("es-419");
    // the app lists the panels again, in the panel's own Spanish
    await relisted;
    expect(await listed()).toMatchObject({ name: "Prueba de idioma", widgets: [{ name: "Estado" }] });
    expect(keptLanguage(local, ["fr-FR"])).toBe("es-419");

    // only the app says it: a panel can't, nor can anyone name a language Paperboard isn't written in
    await (await daemon.panelRpc(PANEL)).fail("system:language", { language: "en" });
    await (await daemon.rpc()).fail("system:language", { language: "de" });
    expect(keptLanguage(local)).toBe("es-419");
});

test("in Spanish, a panel keeps and reads its own secrets, and another panel's own vault holds none of them", async () => {
    const daemon = await startDaemon();
    await (await daemon.rpc()).ok("system:language", { language: "es-419" });
    const owner = await daemon.panelRpc("test.vault");
    await owner.ok("secrets:set", { panelId: "test.vault", name: "token", value: "tok-42" });
    expect(await owner.ok("secrets:get", { panelId: "test.vault", name: "token" })).toEqual({ found: true, value: "tok-42" });
    expect((await owner.ok("secrets:list", { panelId: "test.vault" })).keys).toEqual(["token"]);
    const other = await daemon.panelRpc("test.other");
    expect(await other.ok("secrets:get", { panelId: "test.other", name: "token" })).toEqual({ found: false, value: null });
    expect((await other.ok("secrets:list", { panelId: "test.other" })).keys).toEqual([]);
});
