// Palworld's blocks, run as Blocks runs them, on a server of the test daemon
// whose game is the stand-in fakePalworld.main.ts.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { gameServer } from "./helpers/game";
import { gameBlocks } from "./helpers/blocks";
import { freePort, installPalworld } from "./helpers/palworld";
import { startServerInstance, stopServerInstance } from "../src/service/lifecycle";

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon?.stop();
});
afterEach(() => setLanguage("en"));

describe("Palworld's blocks", () => {
    test("the running server's FPS and in-game days are read as the Overview reads them", async () => {
        const server = gameServer("palworld", { settings: { port: await freePort(), restPort: await freePort() } });
        installPalworld(server.dir);
        await server.server.game.initialize(false);
        const { read } = await gameBlocks(server.server);
        await startServerInstance(server.server);
        await server.server.waitFor((s) => s.serverStatus === "online", "Palworld to answer its REST API");
        expect([await read("server-fps"), await read("in-game-days")]).toEqual([60, 1]);
        const exit = server.nextExit();
        await stopServerInstance(server.server);
        expect(await exit).toBe(0);
        await expect(read("server-fps")).rejects.toThrow("Palworld is not online, so it has no figures to read");
    });

    test("a server whose REST API opens once its world has loaded comes online in Spanish too", async () => {
        setLanguage("es-419");
        const server = gameServer("palworld", { settings: { port: await freePort(), restPort: await freePort() } });
        installPalworld(server.dir, { restAfterMs: 1500 });
        await server.server.game.initialize(false);
        await startServerInstance(server.server);
        await server.server.waitFor((s) => s.serverStatus === "online", "Palworld to answer its REST API");
        const exit = server.nextExit();
        await stopServerInstance(server.server);
        expect(await exit).toBe(0);
    });
});
