#!/usr/bin/env bun
// The files a release has for one target, run on that target as someone who
// downloaded them would, on folders of their own. The release workflow runs
// it on each target's own runner before anything reaches a release.
//
//   bun scripts/publish/releaseSmoke.ts --target macos-arm64 --dir <release files>
import AdmZip from "adm-zip";
import { spawn, type ChildProcess } from "child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { basename, join, resolve } from "path";
import * as tar from "tar";
import { assetFileName, osOf, paperboardPackages, type Target } from "./publishLib";
import { version } from "./common";
import { hostTarget } from "./binaries";

/** A runner that just started reads everything from a cold disk. */
const WAIT = 60_000;
/** What should end by itself has by then, installers among it. */
const END = 300_000;

const work = mkdtempSync(join(tmpdir(), "paperboard-smoke-"));
const children: ChildProcess[] = [];

/** A folder for what's in one of the files, or for one Paperboard's data. */
function folder(name: string): string {
    const own = join(work, name);
    mkdirSync(own, { recursive: true });
    return own;
}

/** What it says, once it ended well. */
async function run(cmd: string[], env: Record<string, string | undefined> = process.env, cwd?: string): Promise<string> {
    const child = Bun.spawn(cmd, { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: END });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(`${cmd.join(" ")} ended with ${code ?? child.signalCode}\n${out}${err}`);
    return (out + err).trim();
}

async function until<T>(what: string, look: () => Promise<T>, others: () => string): Promise<T> {
    const since = Date.now();
    for (;;) {
        try {
            return await look();
        } catch (err) {
            if (Date.now() - since > WAIT) throw new Error(`${what} never came: ${err instanceof Error ? err.message : String(err)}\n${others()}`);
        }
        await Bun.sleep(200);
    }
}

/** Starts one, and says what it printed when asked. */
function start(program: string, env: Record<string, string | undefined>): { said: () => string; child: ChildProcess } {
    const child = spawn(program, [], { env, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (said += String(part)));
    child.on("exit", (code, signal) => (said += `\n${basename(program)} ended with ${code ?? signal}`));
    return { said: () => said, child };
}

/** Its data is apart from everyone's, and no other computer hears of it. */
function apart(name: string): Record<string, string | undefined> {
    const home = folder(name);
    mkdirSync(join(home, "local"));
    writeFileSync(join(home, "local/network.json"), JSON.stringify({ port: 0, nearby: false }));
    return { ...process.env, PAPERBOARD_DIR: home, XDG_CONFIG_HOME: folder(`${name}-config`) };
}

async function hasVersion(program: string): Promise<void> {
    const said = await run([program, "--version"]);
    if (said !== version) throw new Error(`${basename(program)} says it's version ${JSON.stringify(said)}, and this release is ${version}`);
}

async function isSigned(file: string): Promise<void> {
    await run(["codesign", "--verify", "--deep", "--strict", "--verbose=2", file]);
}

async function smokeCrane(target: Target, dir: string): Promise<void> {
    const archive = join(dir, assetFileName("crane", target));
    const out = folder("crane");
    if (archive.endsWith(".zip")) new AdmZip(archive).extractAllTo(out, true);
    else await tar.x({ file: archive, cwd: out });
    const program = join(out, `papercrane-${target}${osOf(target) === "windows" ? ".exe" : ""}`);
    if (osOf(target) !== "windows" && (statSync(program).mode & 0o111) === 0) throw new Error("the server can't be run as it's unpacked");
    if (osOf(target) === "macos") await isSigned(program);
    await hasVersion(program);

    const env = apart("crane-data");
    const { said, child } = start(program, env);
    const address = await until("the server", () => run([program, "web"], env), said);
    const page = await fetch(address);
    if (!page.ok || !(await page.text()).includes("<script")) throw new Error(`the server's page at ${new URL(address).origin} is ${page.status}`);
    await run([program, "closeall"], env);
    await until("the server's end", async () => {
        if (child.exitCode === null) throw new Error("it still runs");
    }, said);
    console.log(`✓ ${basename(archive)}`);
}

/** The app out of what people get, and the folder with what it was installed from. */
async function unpackApp(target: Target, dir: string): Promise<{ program: string; resources: string }> {
    const file = join(dir, assetFileName("pb", target));
    const out = folder("app");
    switch (osOf(target)) {
        case "macos": {
            // As it's opened by a double click
            await run(["ditto", "-x", "-k", file, out]);
            const bundle = join(out, "Paperboard.app");
            await isSigned(bundle);
            return { program: join(bundle, "Contents/MacOS/Paperboard"), resources: join(bundle, "Contents/Resources") };
        }
        case "windows": {
            await run(["7z", "x", "-y", `-o${out}`, file]);
            const app = join(out, "app");
            await run(["7z", "x", "-y", `-o${app}`, join(out, "$PLUGINSDIR", "app-64.7z")]);
            return { program: join(app, "paperboard.exe"), resources: join(app, "resources") };
        }
        case "linux": {
            chmodSync(file, 0o755);
            await run([file, "--appimage-extract"], undefined, out);
            const app = join(out, "squashfs-root");
            return { program: join(app, "paperboard"), resources: join(app, "resources") };
        }
    }
}

async function smokeApp(name: string, type: string, program: string, resources: string): Promise<void> {
    const installed = readFileSync(join(resources, "package-type"), "utf8").trim();
    if (installed !== type) throw new Error(`${name} says it's of a ${installed}, and would be updated by one`);
    await hasVersion(program);

    const env = apart(`${type}-data`);
    const { said, child } = start(program, env);
    const crane = join(program, "..", osOf(hostTarget()) === "windows" ? "papercrane.exe" : "papercrane");
    await until("the app's server", () => run([crane, "status"], env), said);
    // Opening it once more brings its window to the front, so it ends once there's one. One that has none opens it, and stays
    await until("the app's window", async () => {
        const again = spawn(program, [], { env, stdio: "ignore" });
        const code = await Promise.race([new Promise((done) => again.once("exit", done)), Bun.sleep(5000).then(() => "nothing")]);
        if (code !== 0) again.kill();
        if (code !== 0) throw new Error(`opening it again ended with ${code}`);
    }, said);
    if (child.exitCode !== null) throw new Error(`the app ended:\n${said()}`);
    child.kill();
    await run([crane, "closeall"], env);
    console.log(`✓ ${name}`);
}

/** Installed as an administrator does, in a folder of its own, and removed. */
async function smokeMsi(target: Target, dir: string): Promise<void> {
    const file = paperboardPackages(target, version)[0]!.releaseFile;
    const out = join(folder("msi"), "Paperboard");
    const log = join(work, "msiexec.log");
    const msiexec = async (...how: string[]) => {
        await run(["msiexec", ...how, "/qn", "/l*v", log]).catch((err) => {
            throw new Error(`${err instanceof Error ? err.message : String(err)}\n${existsSync(log) ? readFileSync(log, "utf16le").slice(-4000) : ""}`);
        });
    };
    await msiexec("/i", join(dir, file), `APPLICATIONFOLDER=${out}`);
    try {
        await smokeApp(file, "msi", join(out, "paperboard.exe"), join(out, "resources"));
    } finally {
        await msiexec("/x", join(dir, file));
    }
    if (existsSync(join(out, "paperboard.exe"))) throw new Error(`${file} leaves the app when it's removed: ${readdirSync(out).join(", ")}`);
}

const [targetFlag, target, dirFlag, dir] = process.argv.slice(2);
if (targetFlag !== "--target" || dirFlag !== "--dir" || !dir) throw new Error("releaseSmoke.ts --target <target> --dir <release files>");
if (target !== hostTarget()) throw new Error(`${target}'s files only run on it, and this is ${hostTarget()}`);
const files = resolve(dir);
// Whatever is run here, and whatever it does with what it's asked, it never finds the Paperboard of who runs this
Object.assign(process.env, apart("nobody"));
try {
    await smokeCrane(target, files);
    const { program, resources } = await unpackApp(target, files);
    const type = { linux: "AppImage", macos: "zip", windows: "exe" }[osOf(target)];
    await smokeApp(assetFileName("pb", target), type, program, resources);
    if (osOf(target) === "windows") await smokeMsi(target, files);
} finally {
    for (const child of children) child.kill();
    // Windows holds a program's files for a moment after its end
    rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
