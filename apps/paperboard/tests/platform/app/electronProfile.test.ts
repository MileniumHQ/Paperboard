import { beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { profileInUse } from "../../../src/main/electronData";
import { BUILD_TIMEOUT_MS, buildApp, type BuiltApp } from "./support/build";
import { WAIT_MS } from "./support/crane";
import { launchElectron, shellReady } from "./support/electron";
import { tempDataDir, tempDir } from "./support/temp";

let app: BuiltApp;
beforeAll(async () => {
    app = await buildApp();
}, BUILD_TIMEOUT_MS);

// A data folder move waits while Paperboard has the folder open: its
// Electron profile tells, on every system.
describe("an open Electron profile", () => {
    test("is seen while Paperboard runs, and not once it quits", async () => {
        const profile = tempDir("profile-live");
        const electron = await launchElectron({ appDir: app.dir, dataDir: tempDataDir("profile-live"), args: ["--skip-update"], userDataDir: profile });
        await shellReady(electron);
        // Windows: its lockfile is open; elsewhere SingletonLock names a live pid on this host
        if (process.platform !== "win32") expect(fs.readlinkSync(path.join(profile, "SingletonLock"))).toBe(`${os.hostname()}-${electron.child.pid}`);
        expect(profileInUse(profile)).toBe(true);
        await electron.quit();
        expect(profileInUse(profile)).toBe(false);
    }, WAIT_MS * 2);

    if (process.platform !== "win32") {
        test("a lock left by a crashed Paperboard isn't an open profile", () => {
            const profile = tempDir("profile-stale");
            // a pid that has exited
            const gone = spawnSync(process.execPath, ["-e", "0"]).pid;
            fs.symlinkSync(`${os.hostname()}-${gone}`, path.join(profile, "SingletonLock"));
            expect(profileInUse(profile)).toBe(false);
        });
    }
});
