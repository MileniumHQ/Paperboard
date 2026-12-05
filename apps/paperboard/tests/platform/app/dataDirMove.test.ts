// The data folder move, in real Electron: the starts that find a move waiting
// share one single-instance lock, so one makes the move and the others hand
// over to its window, and once it is made Paperboard starts again on the
// moved data.
import { beforeAll, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { paperboardDirIn, readFileIfThere } from "@mileniumhq/paperapi/dataDir";
import { chooseDataDir, type Account } from "../../../src/main/dataDirMove";
import { BUILD_TIMEOUT_MS, buildApp, type BuiltApp } from "./support/build";
import { WAIT_MS, watch } from "./support/crane";
import { electronBinary } from "./support/electron";
import { ownChild, ownPid, tempDir } from "./support/temp";

const QUIET = path.join(import.meta.dir, "support", "quietStart.cjs");

let app: BuiltApp;
beforeAll(async () => {
    app = await buildApp();
}, BUILD_TIMEOUT_MS);

function listTree(dir: string, base = dir): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        const rel = path.relative(base, full).split(path.sep).join("/");
        return entry.isDirectory() ? [rel, ...listTree(full, base)] : [rel];
    }).sort();
}

test("two starts against one waiting move: one moves the data, the other hands over to it", async () => {
    const homeDir = tempDir("move-home");
    const account: Account = { home: homeDir, env: { XDG_CONFIG_HOME: path.join(homeDir, ".config"), APPDATA: path.join(homeDir, "AppData", "Roaming") } };
    const data = path.join(homeDir, ".paperboard");
    fs.mkdirSync(path.join(data, "local"), { recursive: true });
    fs.mkdirSync(path.join(data, "files", "dev.example.worlds"), { recursive: true });
    fs.writeFileSync(path.join(data, "local", "secrets.json"), '{"a":"b"}');
    for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(data, "files", "dev.example.worlds", `region${i}.dat`), `region ${i}`);
    const before = listTree(data);
    const to = path.join(tempDir("move-to"), "Paperboard");
    chooseDataDir(data, to, true, account);
    // Paperboard still has the folder open: the moving start waits for it
    fs.writeFileSync(path.join(data, "papercrane.pid"), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), execPath: process.execPath }));

    const pids = tempDir("move-pids");
    const env: NodeJS.ProcessEnv = { ...process.env, ...account.env, HOME: homeDir, USERPROFILE: homeDir, PB_TEST_PIDS: pids };
    for (const name of ["PAPERBOARD_DIR", "ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", "PAPERCRANE_PORT"]) delete env[name];
    // one explicit profile, so a relaunched app never reaches an Electron folder outside this test
    const profile = tempDir("move-profile");
    const start = (label: string) =>
        watch(ownChild(spawn(electronBinary(), ["--require", QUIET, app.dir, `--user-data-dir=${profile}`], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })), label);

    const first = start("first start");
    await first.waitFor("the wait", (out) => out.includes("[Move] waiting for Paperboard to close"));
    const second = start("second start");
    expect((await second.exited).code).toBe(0);
    expect(second.output()).toContain("[Move] another start is making the move");
    // nothing moved while the first one waits
    expect(listTree(data).filter((name) => name !== "papercrane.pid")).toEqual(before);
    expect(fs.existsSync(to)).toBe(false);

    fs.rmSync(path.join(data, "papercrane.pid"));
    expect((await first.exited).code).toBe(0);
    expect(first.output()).toContain(`[Move] made: the data is in ${to}`);
    expect(paperboardDirIn(homeDir, path.join, readFileIfThere(fs), account.env)).toBe(to);
    expect(listTree(to)).toEqual(before);
    expect(fs.readFileSync(path.join(to, "local", "secrets.json"), "utf8")).toBe('{"a":"b"}');
    expect(fs.existsSync(data)).toBe(false);

    // the first start started Paperboard again, on the moved data
    const relaunched = await new Promise<number>((resolve, reject) => {
        const started = new Set([first.child.pid, second.child.pid]);
        const deadline = Date.now() + WAIT_MS;
        const look = () => {
            const pid = fs.readdirSync(pids).map(Number).find((p) => !started.has(p));
            if (pid) resolve(pid);
            else if (Date.now() > deadline) reject(new Error("Paperboard didn't start again after the move"));
            // quiet: the relaunch isn't our child, so there is no event to wait on; bounded by the deadline
            else setTimeout(look, 100);
        };
        look();
    });
    ownPid(relaunched);
    process.kill(relaunched, "SIGKILL");
}, WAIT_MS * 3);
