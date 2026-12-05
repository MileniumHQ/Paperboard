import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { backupLocationsApi, processApi } from "@mileniumhq/paperapi";
import { serverCalls } from "./helpers/serverCall";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { installFakeJava } from "./helpers/fakeJava";
import { installPanel, restartService, servicesState, waitForFile } from "./helpers/installedPanel";
import { writeTree } from "./helpers/tmp";
import { PANEL_ID } from "../src/servers";
import { javaPackageFor } from "../src/lib/versionProfile";

const dataDir = process.env.PAPERBOARD_DIR!;
// the server from before several servers keeps the panel's own folder, and its bare process and port names
const legacyDir = path.join(dataDir, "files", PANEL_ID);
const configFile = path.join(dataDir, "configs", `${PANEL_ID}.json`);
const ID = "s-0123456789ab";
const SETTINGS = { configured: true, software: "paper", version: "1.21.1", ramGB: 3, dailyRestart: null };
const SAVED = {
    version: 2,
    serversDirectory: "servers-0123456789ab",
    legacyServer: ID,
    servers: [{ id: ID, name: "Minecraft server", game: "minecraft", directory: "", createdAt: 1, settings: SETTINGS }],
};
const runs = () => fs.readFileSync(path.join(legacyDir, "runs.log"), "utf8").split("\n").filter(Boolean).map(Number);
const alive = (pid: number) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
        throw err;
    }
};

let daemon: TestDaemon;
beforeAll(async () => {
    installPanel(dataDir);
    // started by hand below, once the server is running, as an update finds it
    const manifest = path.join(dataDir, "panels", PANEL_ID, "manifest.json");
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), autostart: false }));
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify(SAVED));
    writeTree(legacyDir, { "server.jar": "jar", "eula.txt": "eula=true\n", "world/level.dat": "the world", "fake-server.json": JSON.stringify({ players: ["carol"] }) });
    installFakeJava(javaPackageFor("1.21.1")!, dataDir);
    daemon = await startTestDaemon();
});
afterAll(async () => {
    if (fs.existsSync(path.join(legacyDir, "runs.log"))) for (const pid of runs()) if (alive(pid)) process.kill(pid, "SIGKILL");
    await daemon?.stop();
});

// Game Server keeps the server from before several servers, its running process and its backups through restarts.
describe("the server from before several servers", () => {
    test("keeps its settings and running process through a restart; its calls act on it", async () => {
        // what the last service left: its server running under the bare process id
        const java = path.join(dataDir, "packages", javaPackageFor("1.21.1")!, "bin", process.platform === "win32" ? "java.exe" : "java");
        await processApi.start({ id: "mc-server", command: java, args: ["-jar", "server.jar", "nogui"], cwd: legacyDir });
        await waitForFile(path.join(legacyDir, "runs.log"), (text) => text.trim().length > 0, "the server to start");
        const [pid] = runs();

        await restartService();
        expect(JSON.parse(fs.readFileSync(configFile, "utf8"))).toMatchObject(SAVED);

        const legacy = await servicesState().waitFor(ID, (s) => s.serverStatus === "online" && s.onlinePlayers.includes("carol"), "the legacy server online with its player");
        expect(legacy.ramAllocation).toBe(3);
        expect(runs()).toEqual([pid!]);

        // a call for the server reaches the process it already ran
        await serverCalls(ID).runCommand({ command: "say from its page" });
        await waitForFile(path.join(legacyDir, "commands.log"), (text) => text.includes("say from its page"), "the call to reach the server");
        expect(fs.readFileSync(path.join(legacyDir, "world", "level.dat"), "utf8")).toBe("the world");

        // its folder is the panel's whole storage: its backup leaves out the other servers and the panel's own folders, and so does its restore
        await backupLocationsApi.setForPanel(PANEL_ID, "local");
        const backup = await serverCalls(ID).backUp({ label: "legacy" });
        expect(backup).toMatchObject({ target: ID, label: "legacy", paths: [""] });
        expect(backup.exclude).toEqual(expect.arrayContaining([SAVED.serversDirectory, ".steam", ".minecraft-resume"]));
        const beside = path.join(legacyDir, SAVED.serversDirectory, "s-other", "world", "level.dat");
        fs.mkdirSync(path.dirname(beside), { recursive: true });
        fs.writeFileSync(beside, "another server's world");
        fs.writeFileSync(path.join(legacyDir, "world", "level.dat"), "changed since the backup");
        await serverCalls(ID).restoreBackup({ backupId: backup.id });
        expect(fs.readFileSync(path.join(legacyDir, "world", "level.dat"), "utf8")).toBe("the world");
        expect(fs.readFileSync(beside, "utf8")).toBe("another server's world");
        // it was running, so it runs again on the restored files
        await servicesState().waitFor(ID, (s) => s.serverStatus === "online" && runs().length === 2, "the legacy server to start again");

        await serverCalls(ID).stopServer();
        await servicesState().waitFor(ID, (s) => s.serverStatus === "offline", "the legacy server to stop");
    });
});
