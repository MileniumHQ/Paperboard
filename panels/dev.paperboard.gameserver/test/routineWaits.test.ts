import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { backupApi, backupLocationsApi, computersApi } from "@mileniumhq/paperapi";
import { waitFor } from "testkit/wait";
import { serverCalls } from "./helpers/serverCall";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { installFakeJava } from "./helpers/fakeJava";
import { installPanel, restartService } from "./helpers/installedPanel";
import { writeTree } from "./helpers/tmp";
import { PANEL_ID } from "../src/servers";
import { javaPackageFor } from "../src/lib/versionProfile";
import { ROUTINE_BACKUP_LABEL } from "../src/backupSchedule";

// A routine backup whose location is a storage device that isn't plugged in
// waits for it instead of failing, and runs once something changes where
// backups go. The drive is one this computer added and that was pulled out:
// its location is in the computers' shared list, and no drive has its id.

const SERVERS = "servers-0123456789ab";
const dataDir = process.env.PAPERBOARD_DIR!;
const configFile = path.join(dataDir, "configs", `${PANEL_ID}.json`);
const DRIVE = "d-0000000000aa";

let daemon: TestDaemon;
beforeAll(async () => {
    installPanel(dataDir);
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify({
        version: 2,
        serversDirectory: SERVERS,
        servers: [{ id: "s-w", name: "Server s-w", game: "minecraft", directory: `${SERVERS}/s-w`, createdAt: 0, settings: { configured: true, software: "paper", version: "1.21.1" } }],
    }));
    writeTree(path.join(dataDir, "files", PANEL_ID, SERVERS, "s-w"), { "server.jar": "jar", "eula.txt": "eula=true\n", "world/level.dat": "world" });
    installFakeJava(javaPackageFor("1.21.1")!, dataDir);

    // the computer's id is made on its first start; the drive is added as that computer's
    daemon = await startTestDaemon();
    const own = (await computersApi.list()).find((computer) => computer.isThis)!.id;
    await daemon.stop();
    const shared = path.join(dataDir, "local", "shared.json");
    // a computer alone has written nothing to it yet
    const lines: { count: number }[] = fs.existsSync(shared) ? JSON.parse(fs.readFileSync(shared, "utf8")).lines : [];
    const count = Math.max(0, ...lines.map((line) => line.count)) + 1;
    const device = { id: DRIVE, label: "USB", rev: "", kind: "device", device: { computer: own, driveId: "0".repeat(32) } };
    fs.writeFileSync(shared, JSON.stringify({ lines: [...lines, { key: `location/${DRIVE}`, value: device, by: own, count, life: 1 }] }));
    daemon = await startTestDaemon();
    await restartService();
});
afterAll(async () => {
    await daemon?.stop();
});

describe("a routine backup waits for its drive", () => {
    test("it waits without failing while the drive isn't plugged in, and runs once the backups say something changed", async () => {
        await backupLocationsApi.setForPanel(PANEL_ID, DRIVE);
        await serverCalls("s-w").writeBackupSchedule({ schedule: { everyHours: 24, keep: 7 } });
        // it falls due as the service starts
        const due = new Date(Date.now() - 1000).toISOString();
        const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
        config.servers[0].backupSchedule.nextRunAt = due;
        fs.writeFileSync(configFile, JSON.stringify(config));
        await restartService();

        const waiting = await waitFor("the routine backup to wait", async () => {
            const schedule = await serverCalls("s-w").readBackupSchedule();
            return schedule?.waiting === undefined ? null : schedule;
        }, { timeoutMs: 60_000, intervalMs: 200 });
        // not a failure: nothing is recorded, and it stays due
        expect(waiting).toMatchObject({ waiting: "USB isn't plugged in", last: null, nextRunAt: due });

        // the server's backups go somewhere that's there now: the waiting one runs
        await backupLocationsApi.setForPanel(PANEL_ID, "local");
        const ran = await waitFor("the waiting routine backup to run", async () => (await serverCalls("s-w").readBackupSchedule())?.last ?? null, { timeoutMs: 60_000, intervalMs: 200 });
        expect(ran).toMatchObject({ ok: true, message: null });
        expect((await serverCalls("s-w").readBackupSchedule())?.waiting).toBeUndefined();
        expect((await backupApi.list(PANEL_ID, { target: "s-w" })).map((b) => b.label)).toEqual([ROUTINE_BACKUP_LABEL]);
    });
});
