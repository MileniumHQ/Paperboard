import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { strToU8, zipSync } from "fflate";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { gameServer } from "./helpers/game";
import { fakeSteamcmd, STEAM_FIXTURES } from "./helpers/steamcmd";
import { readTree, tempDir, writeTree } from "./helpers/tmp";
import { installApp, installedBuild, latestBuild, parseAppSize, parseLatestBuild } from "../src/games/steam/steamcmd";
import { steamUpdateStatus } from "../src/games/steam/installAction";
import { waitUntil } from "../src/games/serviceKit";
import { palworldService } from "../src/games/palworld/service";
import { PALWORLD_APP_ID } from "../src/games/palworld";
import { unpackArchive, unpackTmodloader } from "../src/games/terraria/install";
import { activateRelease, recoverRelease } from "../src/games/releaseSwap";

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon?.stop();
});

const TF2 = 232250;
const PALWORLD_INFO = path.join(STEAM_FIXTURES, "palworld-app-info.txt");
const TF2_INFO = path.join(STEAM_FIXTURES, "tf2-app-info.txt");
const DEFAULT_INI = "[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(AdminPassword=\"\",ServerPassword=\"\",RESTAPIPort=8212)\n";
const appUpdates = (runs: string[][]) => runs.filter((args) => args.includes("+app_update"));

// Steam and Terraria installs and updates are verified.
describe("Steam and Terraria installs", () => {
    test("the public build is read from depots, branches, public, and an update is offered only for an install that differs", async () => {
        const steam = fakeSteamcmd({ appInfo: { [PALWORLD_APP_ID]: PALWORLD_INFO, [TF2]: TF2_INFO } });
        expect(await latestBuild(PALWORLD_APP_ID)).toBe("25247047");
        expect(await latestBuild(TF2)).toBe("26334371");
        expect(steam.runs()).toEqual([
            ["+login", "anonymous", "+app_info_update", "1", "+app_info_print", String(PALWORLD_APP_ID), "+quit"],
            ["+login", "anonymous", "+app_info_update", "1", "+app_info_print", String(TF2), "+quit"],
        ]);

        const dir = tempDir();
        const spec = { appId: PALWORLD_APP_ID, installDir: async () => dir };
        expect(await steamUpdateStatus(spec)).toEqual({ installed: null, latest: "25247047", updateAvailable: false });
        const manifest = (build: string) => writeTree(dir, { [`steamapps/appmanifest_${PALWORLD_APP_ID}.acf`]: `"AppState"\n{\n\t"buildid"\t\t"${build}"\n}\n` });
        manifest("25247047");
        expect(await steamUpdateStatus(spec)).toEqual({ installed: "25247047", latest: "25247047", updateAvailable: false });
        manifest("24000000");
        expect(await steamUpdateStatus(spec)).toEqual({ installed: "24000000", latest: "25247047", updateAvailable: true });

        // the public branch, not another branch's build that appears first
        const lines = fs.readFileSync(TF2_INFO, "utf8").split("\n");
        expect(parseLatestBuild(lines, TF2)).toBe("26334371");
        expect(() => parseLatestBuild(lines, 440)).toThrow("SteamCMD printed no information for app 440");

        // the size setup states before it downloads: the app's shared depot and this system's own, at the branch
        expect(parseAppSize(lines, TF2, "public", "linux")).toBe(15089400440 + 156352847 + 9989);
        expect(parseAppSize(lines, TF2, "public", "win32")).toBe(15089400440 + 268076621);
        expect(parseAppSize(lines, TF2, "double-physics-test", "linux")).toBe(14643925483 + 156090787 + 9989);
        expect(() => parseAppSize(lines, TF2, "no-such-branch", "linux")).toThrow("Steam lists no no-such-branch files of app 232250 for linux");
    });

    test("a game on a Steam branch is installed from it, and its updates are that branch's builds", async () => {
        const GMOD = 4020;
        const info = path.join(STEAM_FIXTURES, "gmod-app-info.txt");
        const steam = fakeSteamcmd({ appInfo: { [GMOD]: info }, install: { [GMOD]: { mode: "ok", build: "26623757" } } });
        const dir = tempDir();
        expect(await installApp(GMOD, dir, { branch: "x86-64" })).toBe("26623757");
        expect(appUpdates(steam.runs())).toEqual([["+force_install_dir", dir, "+login", "anonymous", "+app_update", String(GMOD), "-beta", "x86-64", "validate", "+quit"]]);
        // the public branch has another build: an install from x86-64 is not behind it
        expect(await latestBuild(GMOD)).toBe("25375525");
        expect(await steamUpdateStatus({ appId: GMOD, branch: "x86-64", installDir: async () => dir })).toEqual({ installed: "26623757", latest: "26623757", updateAvailable: false });
        await expect(latestBuild(GMOD, { branch: "no-such-branch" })).rejects.toThrow("Steam lists no no-such-branch build for app 4020");
        for (const bad of ["x86-64 +quit", "", "a/b", "-validate x"]) {
            expect(() => installApp(GMOD, dir, { branch: bad })).toThrow("Not a Steam branch name");
            expect(() => latestBuild(GMOD, { branch: bad })).toThrow("Not a Steam branch name");
        }
    });

    test("output cut short, or a manifest without a build, throws instead of guessing", async () => {
        fakeSteamcmd({ appInfo: { [PALWORLD_APP_ID]: PALWORLD_INFO }, truncateInfo: true });
        await expect(latestBuild(PALWORLD_APP_ID)).rejects.toThrow(`Could not read the newest build of app ${PALWORLD_APP_ID}`);
        const dir = tempDir();
        writeTree(dir, { [`steamapps/appmanifest_${PALWORLD_APP_ID}.acf`]: '"AppState"\n{\n\t"appid"\t\t"2394010"\n}\n' });
        await expect(installedBuild(PALWORLD_APP_ID, dir)).rejects.toThrow(`Steam's app manifest for ${PALWORLD_APP_ID} names no build`);
    });

    test("an install counts only when SteamCMD confirms this app, and a failure carries SteamCMD's reason and last lines", async () => {
        const dir = tempDir();
        fakeSteamcmd({ install: { [TF2]: { mode: "other-app", build: "1" } } });
        await expect(installApp(TF2, dir)).rejects.toThrow(`Steam download of app ${TF2} failed: SteamCMD did not confirm the install`);
        fakeSteamcmd({ install: { [TF2]: { mode: "silent", build: "1" } } });
        await expect(installApp(TF2, dir)).rejects.toThrow("SteamCMD did not confirm the install");

        const steam = fakeSteamcmd({ install: { [TF2]: { mode: "fail", reason: "No subscription" } } });
        const failure = await installApp(TF2, dir).then(() => null, (err: Error) => err.message);
        expect(failure).toContain(`Steam download of app ${TF2} failed: No subscription (SteamCMD exited with 8)`);
        expect(failure).toContain(`ERROR! Failed to install app '${TF2}' (No subscription)`);
        expect(appUpdates(steam.runs())).toHaveLength(1);
    });

    test("a fresh SteamCMD's Missing configuration is retried once, and only once", async () => {
        const dir = tempDir();
        const steam = fakeSteamcmd({ install: { [TF2]: { mode: "missing-config-once", build: "26334371" } } });
        expect(await installApp(TF2, dir)).toBe("26334371");
        expect(appUpdates(steam.runs())).toHaveLength(2);
        expect(appUpdates(steam.runs())[0]).toEqual(["+force_install_dir", dir, "+login", "anonymous", "+app_update", String(TF2), "validate", "+quit"]);

        const always = fakeSteamcmd({ install: { [TF2]: { mode: "fail", reason: "Missing configuration" } } });
        await expect(installApp(TF2, tempDir())).rejects.toThrow("failed: Missing configuration");
        expect(appUpdates(always.runs())).toHaveLength(2);
    });

    test("a second install while one downloads joins it instead of starting another", async () => {
        const steam = fakeSteamcmd({ install: { [PALWORLD_APP_ID]: { mode: "ok", build: "25247047", files: { "DefaultPalWorldSettings.ini": DEFAULT_INI, "PalServer.sh": "#!/bin/sh\n" } } } });
        const server = gameServer("palworld", { settings: { configured: false } });
        await server.server.game.initialize(false);
        const [first, second] = [server.server.game.installUpdate!(), server.server.game.installUpdate!()];
        expect(second).toBe(first);
        await Promise.all([first, second]);
        expect(appUpdates(steam.runs())).toHaveLength(1);
        expect(server.server.settings).toMatchObject({ configured: true, build: "25247047" });
        expect(server.server.state.installProgress).toEqual({ stage: "completed", percent: 100 });
        // the game's own setup ran after the download: its settings file exists, with no password in it
        expect(readTree(path.join(server.dir, "saved"))["Config/LinuxServer/PalWorldSettings.ini"]).toContain('AdminPassword=""');
    });

    test("a stopped Steam download ends SteamCMD and takes its staged part away; one stopped while it commits finishes", async () => {
        const dir = tempDir();
        const holding = (onHold: () => void) => (line: string) => { if (line.includes("[fake] holding")) onHold(); };
        fakeSteamcmd({ install: { [TF2]: { mode: "ok", build: "1", hold: "download" } } });
        const stop = new AbortController();
        let held = false;
        const stopped = installApp(TF2, dir, { signal: stop.signal, onLine: holding(() => { held = true; }) });
        await waitUntil(() => held, 20_000, "SteamCMD to hold its download", 20);
        stop.abort(new Error("STOPPED"));
        // it answers once SteamCMD has exited, never while it still writes
        await expect(stopped).rejects.toThrow("STOPPED");
        expect(fs.existsSync(path.join(dir, "steamapps", "downloading", String(TF2)))).toBe(false);
        expect(await installedBuild(TF2, dir)).toBeNull();

        // committing changes the install: a stop there is too late, and it finishes
        const steam = fakeSteamcmd({ install: { [TF2]: { mode: "ok", build: "2", hold: "commit" } } });
        const late = new AbortController();
        let committing = false;
        const finishing = installApp(TF2, dir, { signal: late.signal, onLine: holding(() => { committing = true; }) });
        await waitUntil(() => committing, 20_000, "SteamCMD to hold its commit", 20);
        late.abort(new Error("STOPPED"));
        steam.release(TF2);
        expect(await finishing).toBe("2");
    });

    test("callers following one install each stop only their own wait; the download stops once all have", async () => {
        const files = { "DefaultPalWorldSettings.ini": DEFAULT_INI, "PalServer.sh": "#!/bin/sh\n" };
        const steam = fakeSteamcmd({ install: { [PALWORLD_APP_ID]: { mode: "ok", build: "25247047", hold: "download", files } } });
        const server = gameServer("palworld", { settings: { configured: false } });
        await server.server.game.initialize(false);
        const install = server.server.game.installUpdate!;
        const [a, b] = [new AbortController(), new AbortController()];
        const [first, second] = [install(a.signal), install(b.signal)];
        await waitUntil(() => server.server.state.installProgress?.stage === "downloading", 20_000, "the download to start", 20);
        a.abort(new Error("FIRST STOPPED"));
        await expect(first).rejects.toThrow("FIRST STOPPED");
        steam.release(PALWORLD_APP_ID);
        await second;
        expect(appUpdates(steam.runs())).toHaveLength(1);
        expect(server.server.settings).toMatchObject({ configured: true, build: "25247047" });

        fakeSteamcmd({ install: { [PALWORLD_APP_ID]: { mode: "ok", build: "25247048", hold: "download", files } } });
        const alone = new AbortController();
        const update = install(alone.signal);
        await waitUntil(() => server.server.state.installProgress?.stage === "downloading", 20_000, "the update to start", 20);
        alone.abort(new Error("STOPPED"));
        await expect(update).rejects.toThrow("STOPPED");
        await waitUntil(() => server.server.state.installProgress?.stage === "error", 20_000, "the download to stop", 20);
        // the build it had is the build it has, with nothing half-downloaded beside it
        expect(server.server.settings).toMatchObject({ build: "25247047" });
        const left = fs.readdirSync(server.dir, { recursive: true, encoding: "utf8" });
        // SteamCMD's staging folder is where the check looks, and the download's part is gone from it
        expect(left.some((file) => file.endsWith(path.join("steamapps", "downloading")))).toBe(true);
        expect(left.filter((file) => file.includes(path.join("steamapps", "downloading", String(PALWORLD_APP_ID))))).toEqual([]);

        // stopped while Steam commits, it still finishes: an install asked for meanwhile waits for it and takes its build
        const committing = fakeSteamcmd({ install: { [PALWORLD_APP_ID]: { mode: "ok", build: "25247049", hold: "commit", files } } });
        const late = new AbortController();
        const stoppedLate = install(late.signal);
        await waitUntil(() => server.server.state.installProgress?.bytes?.total === 10 && server.server.state.installProgress.bytes.done === 1, 20_000, "Steam to commit", 20);
        late.abort(new Error("STOPPED"));
        await expect(stoppedLate).rejects.toThrow("STOPPED");
        const again = install();
        committing.release(PALWORLD_APP_ID);
        await again;
        expect(appUpdates(committing.runs())).toHaveLength(1);
        expect(server.server.settings).toMatchObject({ build: "25247049" });
    });

    test("a Terraria archive with the wrong size or SHA-256 is refused before anything is written", async () => {
        const target = tempDir();
        const fake = zipSync({ "1458/Linux/TerrariaServer.bin.x86_64": strToU8("not terraria") });
        await expect(unpackArchive(fake, path.join(target, "staging"), "1.4.5.8", "linux")).rejects.toThrow("Terraria archive size/SHA-256 mismatch; nothing was installed");
        await expect(unpackTmodloader(fake, path.join(target, "staging"), "2026.08.3.0")).rejects.toThrow("tModLoader archive size/SHA-256 mismatch; nothing was installed");
        expect(fs.readdirSync(target)).toEqual([]);
    });

    test("an install swap cut short recovers the release it replaced, and never touches worlds", async () => {
        const root = tempDir();
        writeTree(root, { "worlds/World.wld": "world", "install/1458.previous/Linux/TerrariaServer.bin.x86_64": "old release" });
        const target = path.join(root, "install", "1458");
        // the old release was moved aside and the new one never arrived
        await recoverRelease(target);
        expect(readTree(root)).toEqual({ "install/": "", "install/1458/": "", "install/1458/Linux/": "", "install/1458/Linux/TerrariaServer.bin.x86_64": "old release", "worlds/": "", "worlds/World.wld": "world" });

        // the new release arrived but the old was not yet removed
        writeTree(root, { "install/1458.previous/Linux/TerrariaServer.bin.x86_64": "older release" });
        await expect(activateRelease(path.join(root, "staging"), target, "Terraria")).rejects.toThrow("A Terraria release swap needs recovery");
        await recoverRelease(target);
        expect(fs.existsSync(`${target}.previous`)).toBe(false);
        expect(fs.readFileSync(path.join(target, "Linux", "TerrariaServer.bin.x86_64"), "utf8")).toBe("old release");

        writeTree(root, { "staging/Linux/TerrariaServer.bin.x86_64": "new release" });
        await activateRelease(path.join(root, "staging"), target, "Terraria");
        expect(readTree(root)).toEqual({ "install/": "", "install/1458/": "", "install/1458/Linux/": "", "install/1458/Linux/TerrariaServer.bin.x86_64": "new release", "worlds/": "", "worlds/World.wld": "world" });
    });
});
