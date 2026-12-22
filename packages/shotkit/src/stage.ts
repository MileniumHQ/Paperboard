// A stage: a Paperboard of its own for screenshots, nothing of this computer's
// in it, not even its name (STAGE_COMPUTER). It runs the app from this
// checkout in browser mode (headless Electron, the shell served to a tab),
// over a throwaway PAPERBOARD_DIR with every panel of the repository
// installed, and a HOME of its own, so no shell prompt, file or disk of the
// person's shows up. A panel with a stand-in (shots/standIn.ts) runs it in
// place of its service; the rest run their own. Every service runs on the
// stage's clock, as its pages do, so what it stamps (a recent file, a log
// line) reads as the page's moment. Nothing reaches the network: the registry
// is the stage's own (registry.ts), and stand-ins make up what a platform
// would answer.
//
// Other computers a scene needs (Shots.computers) are Paperboard servers run
// from this checkout, each over a folder of its own beside the stage's, paired
// with the stage's computer as the app pairs one.
//
// Everything the app runs is one process group, and each other computer's
// another; they're stopped together.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { REPO_DIR } from "./repo";
import { childEnv } from "testkit/env";
import { readHandshake } from "testkit/handshake";
import { pairCranes, type PairableCrane } from "testkit/pairing";
import { Rpc } from "testkit/rpc";
import { waitFor } from "testkit/wait";
import { clockScript, DEFAULT_TIME_ZONE, NOW_ENV } from "./clock";
import { ensureBuilt } from "./build";
import { startRegistry, type StageRegistry } from "./registry";
import { STAGE_COMPUTER } from "./seed";
import { COMPUTER_FILE } from "./standIn";
import { PANELS_DIR, panelShots, type OtherComputer, type Shots, type StagePrep } from "./scenes";

const APP_DIR = path.join(REPO_DIR, "apps/paperboard");
const START_MS = 180_000;
const STOP_MS = 15_000;

export interface StageOptions {
    /** the moment it is, as epoch ms (clock.ts) */
    now: number;
    timeZone?: string;
    /** the system's language, BCP 47: Paperboard shows the closest it has, as on a computer where none was chosen */
    locale: string;
    /** the scenes the stage is for: what their prepare() writes is there before the app starts */
    shots: Shots;
    /** each line the app prints, as it prints it */
    onOutput?: (line: string) => void;
}

export interface Stage {
    dataDir: string;
    home: string;
    /** the shell's address */
    origin: string;
    /** signs a browser in; works once */
    signInUrl: string;
    /** what the app printed, for when something went wrong */
    output(): string;
    /** stops everything the stage runs and removes its folder */
    stop(): Promise<void>;
}

/** the Go caches of this person, so a stage's own HOME doesn't build the supervisor from nothing */
function goCaches(): Record<string, string> {
    const read = spawnSync("go", ["env", "GOCACHE", "GOMODCACHE", "GOPATH"], { encoding: "utf8" });
    if (read.status !== 0) throw new Error(`Shotkit needs Go to start Paperboard (\`go env\` failed: ${read.stderr || read.error?.message})`);
    const [cache, modCache, goPath] = read.stdout.trim().split("\n");
    return { GOCACHE: cache!, GOMODCACHE: modCache!, GOPATH: goPath! };
}

/**
 * The panel installed in the stage as a copy of what it ships (no source,
 * tests or packages): Paperboard serves nothing through a link below a
 * panel's folder, and the copy's manifest can name the stand-in as its
 * service. Its node_modules is the repository's, so its service finds
 * the packages it leaves out of its bundle, as it does in the checkout.
 * The stand-in is bundled for Node, as the panel's own service is. The
 * service the manifest names starts the stage's clock first.
 */
async function installPanel(panelDir: string, dataDir: string, standIn: boolean, now: number, computer: string | null = null): Promise<void> {
    const manifest = JSON.parse(fs.readFileSync(path.join(panelDir, "manifest.json"), "utf8")) as { id: string; service?: string };
    const dir = path.join(dataDir, "panels", manifest.id);
    fs.mkdirSync(dir, { recursive: true });
    for (const entry of fs.readdirSync(panelDir)) {
        if (["manifest.json", "node_modules", "src", "test"].includes(entry)) continue;
        fs.cpSync(path.join(panelDir, entry), path.join(dir, entry), { recursive: true, dereference: true });
    }
    fs.symlinkSync(path.join(REPO_DIR, "node_modules"), path.join(dir, "node_modules"));
    // on another computer, which one, for its stand-in (standIn.ts otherComputer)
    if (computer !== null) fs.writeFileSync(path.join(dir, COMPUTER_FILE), JSON.stringify({ name: computer }));
    if (standIn) {
        const built = await Bun.build({ entrypoints: [path.join(panelDir, "shots", "standIn.ts")], target: "node", format: "esm", external: ["@mileniumhq/paperui"] });
        if (!built.success) throw new Error(`Bundling ${manifest.id}'s stand-in failed:\n${built.logs.map(String).join("\n")}`);
        // where the built service is: what a service was built with beside it (a worker, WebAssembly) is there for its stand-in too
        const beside = path.posix.dirname(manifest.service!);
        fs.writeFileSync(path.join(dir, beside, "shotkit-stand-in.js"), await built.outputs[0]!.text());
        manifest.service = `./${path.posix.join(beside, "shotkit-stand-in.js")}`;
    }
    if (manifest.service) {
        // an import runs before the module that imports it: the clock is set before the service reads it
        fs.writeFileSync(path.join(dir, "shotkit-clock.js"), clockScript(now));
        fs.writeFileSync(path.join(dir, "shotkit-service.js"), `import "./shotkit-clock.js";\nexport { default } from ${JSON.stringify(manifest.service)};\n`);
        manifest.service = "./shotkit-service.js";
    }
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 4));
}

/** the repository's panels, each with whether it has a stand-in */
function repoPanels(): { dir: string; hasStandIn: boolean }[] {
    return fs.readdirSync(PANELS_DIR).sort().flatMap((entry) => {
        const dir = path.join(PANELS_DIR, entry);
        if (!fs.existsSync(path.join(dir, "manifest.json"))) return [];
        return [{ dir, hasStandIn: fs.existsSync(path.join(dir, "shots", "standIn.ts")) }];
    });
}

/** whether any process of the group `pgid` is still running */
function groupAlive(pgid: number): boolean {
    try {
        process.kill(-pgid, 0);
        return true;
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
        throw err;
    }
}

/**
 * Stops the group the stage started (Electron, the daemon, the services,
 * their shells) and resolves once every process in it is gone, not only the
 * launcher: one left behind writes into the data folder after it's deleted.
 */
async function stopGroup(child: ChildProcess): Promise<void> {
    const pgid = child.pid!;
    const signal = (name: NodeJS.Signals) => {
        if (groupAlive(pgid)) process.kill(-pgid, name);
    };
    const gone = async (ms: number) => {
        const deadline = Date.now() + ms;
        while (groupAlive(pgid)) {
            if (Date.now() > deadline) return false;
            await Bun.sleep(100);
        }
        return true;
    };
    signal("SIGTERM");
    if (await gone(STOP_MS)) return;
    signal("SIGKILL");
    if (!(await gone(STOP_MS))) throw new Error(`The stage's processes (group ${pgid}) didn't stop`);
}

/** what everything a stage runs starts with: its folder, its HOME, its clock, no network */
function stageEnv(dataDir: string, home: string, registry: string, options: StageOptions): NodeJS.ProcessEnv {
    return childEnv(dataDir, {
        ...goCaches(),
        HOME: home,
        USER: "pxlkt",
        LOGNAME: "pxlkt",
        TZ: options.timeZone ?? DEFAULT_TIME_ZONE,
        LANGUAGE: options.locale.replace("-", "_"),
        LANG: `${options.locale.replace("-", "_")}.UTF-8`,
        LC_ALL: undefined,
        LC_MESSAGES: undefined,
        [NOW_ENV]: String(options.now),
        ORIGAMI_REGISTRY_URL: registry,
    });
}

/** a crane that has written its handshake, as pairing reaches it */
function craneAt(dataDir: string, pid?: number): PairableCrane | null {
    const handshake = readHandshake(dataDir);
    if (!handshake || (pid !== undefined && handshake.pid !== pid)) return null;
    if (!handshake.token) throw new Error(`The crane in ${dataDir} wrote no host token`);
    const url = `ws://127.0.0.1:${handshake.port}`;
    const token = handshake.token;
    return { dataDir, port: handshake.listen.port, url, rpc: () => Rpc.authed(url, token) };
}

/**
 * Starts another computer: a Paperboard server from this checkout over a
 * folder of its own, with every panel installed as on the stage's computer,
 * paired with `near` and named. Resolves with its process, for stopping.
 */
async function startComputer(computer: OtherComputer, dir: string, near: PairableCrane, panels: ReturnType<typeof repoPanels>, registry: string, options: StageOptions, lines: string[]): Promise<ChildProcess> {
    const home = path.join(dir, "home");
    fs.mkdirSync(home, { recursive: true });
    for (const panel of panels) await installPanel(panel.dir, dir, panel.hasStandIn, options.now, computer.name);
    await computer.prepare?.({ dataDir: dir, home });
    // reachable by the stage's computer as a paired one is, over TLS: a crane on loopback alone can't be paired
    const child = spawn(process.execPath, ["apps/daemon/src/main.ts", "--headless", "--host", "0.0.0.0", "--port", "0"], {
        cwd: REPO_DIR,
        env: stageEnv(dir, home, registry, options),
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
    });
    const read = (chunk: Buffer) => {
        for (const line of chunk.toString().split("\n")) if (line) lines.push(`[${computer.name}] ${line}`);
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
    try {
        const far = await waitFor(`${computer.name} to start`, () => {
            if (child.exitCode !== null || child.signalCode !== null) throw new Error(`${computer.name} exited while starting`);
            return craneAt(dir, child.pid);
        }, { timeoutMs: START_MS });
        await pairCranes(near, far);
        // named by itself, for every computer: a paired one says its own name to the rest
        const rpc = await far.rpc();
        try {
            await rpc.ok("peer:rename", { name: computer.name });
        } finally {
            await rpc.close();
        }
        return child;
    } catch (err) {
        await stopGroup(child);
        throw err;
    }
}

export async function startStage(options: StageOptions): Promise<Stage> {
    const panels = repoPanels();
    ensureBuilt(panels.map((panel) => panel.dir));

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "shotkit-"));
    const home = path.join(dataDir, "home");
    fs.mkdirSync(home);
    const lines: string[] = [];
    let child: ChildProcess | null = null;
    const others: ChildProcess[] = [];
    let registry: StageRegistry | null = null;
    const stop = async () => {
        await Promise.all([...(child ? [child] : []), ...others.splice(0)].map(stopGroup));
        child = null;
        await registry?.close();
        registry = null;
        fs.rmSync(dataDir, { recursive: true, force: true });
    };
    try {
        registry = await startRegistry(panels.map((panel) => panel.dir));
        for (const panel of panels) await installPanel(panel.dir, dataDir, panel.hasStandIn, options.now);
        // the theme follows the page's color scheme, which the camera sets per
        // shot; blur on as on a computer with a GPU (headless Electron has
        // none), motion off so a screen comes to rest at once
        fs.mkdirSync(path.join(dataDir, "local"));
        fs.writeFileSync(path.join(dataDir, "local", "app-settings.json"), JSON.stringify({ darkMode: "system", disableAnimations: true, disableBlur: false, runOnStartup: false }));
        const prep: StagePrep = { dataDir, home };
        for (const panelId of options.shots.alongside ?? []) await (await panelShots(panelId)).prepare?.(prep);
        await options.shots.prepare?.(prep);

        const env = stageEnv(dataDir, home, registry.url, options);
        const launched = spawn(process.execPath, [
            "scripts/launch.ts", "dev", "--",
            "--browser", "--ozone-platform=headless", `--user-data-dir=${path.join(dataDir, "electron")}`,
        ], { cwd: APP_DIR, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
        child = launched;
        const signIn = await new Promise<string>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`Paperboard didn't start within ${START_MS / 1000} s`)), START_MS);
            let partial = "";
            const read = (chunk: Buffer) => {
                partial += chunk.toString();
                const complete = partial.split("\n");
                partial = complete.pop()!;
                for (const line of complete) {
                    lines.push(line);
                    options.onOutput?.(line);
                    const found = /Sign in \(works once[^)]*\): (\S+)/.exec(line);
                    if (found) {
                        clearTimeout(timer);
                        resolve(found[1]!);
                    }
                }
            };
            launched.stdout!.on("data", read);
            launched.stderr!.on("data", read);
            launched.once("exit", (code, signal) => {
                clearTimeout(timer);
                reject(new Error(`Paperboard exited while starting (${signal ?? `exit ${code}`})`));
            });
        });
        const near = craneAt(dataDir);
        if (!near) throw new Error("Paperboard started without writing its crane's handshake");
        // named before anything pairs, so it pairs under this name
        const rpc = await near.rpc();
        try {
            await rpc.ok("peer:rename", { name: STAGE_COMPUTER });
        } finally {
            await rpc.close();
        }
        for (const [i, computer] of (options.shots.computers ?? []).entries()) {
            others.push(await startComputer(computer, path.join(dataDir, "computers", String(i)), near, panels, registry.url, options, lines));
        }
        return {
            dataDir,
            home,
            origin: new URL(signIn).origin,
            signInUrl: signIn,
            output: () => lines.join("\n"),
            stop,
        };
    } catch (err) {
        await stop();
        const tail = lines.slice(-40).join("\n");
        throw new Error(`${err instanceof Error ? err.message : String(err)}${tail ? `\nPaperboard printed:\n${tail}` : ""}`);
    }
}
