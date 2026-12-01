import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import type { App } from "electron";
import { restoreEnv, tempDir } from "testkit/fs";
import { electronDataDir, relocateElectronData } from "../../src/main/electronData";

const dataDir = process.env.PAPERBOARD_DIR;
afterEach(() => restoreEnv("PAPERBOARD_DIR", dataDir));

// Inventory: Core contract — a data folder that can't be made is said, instead of a window that never comes.
test("a data folder that can't be made is an error the app can show, and Electron isn't pointed at it", () => {
    const dir = tempDir();
    // a file where the folder must go: refused for any account, on any system
    process.env.PAPERBOARD_DIR = path.join(dir, "file");
    fs.writeFileSync(process.env.PAPERBOARD_DIR, "");
    const pointed: string[] = [];
    // only what this reads of Electron, which isn't here
    const app = {
        commandLine: { hasSwitch: () => false },
        getPath: () => path.join(dir, "no-older-install"),
        setPath: (name: string) => pointed.push(name),
        setAppLogsPath: () => pointed.push("logs"),
    } as unknown as App;
    expect(relocateElectronData(app)?.message).toContain(`couldn't make its data folder ${electronDataDir()}`);
    expect(pointed).toEqual([]);
});
