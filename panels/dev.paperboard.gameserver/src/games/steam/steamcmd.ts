import fs from "node:fs/promises";
import path from "node:path";
import { fileApi as rawFiles, processApi, SerialQueue } from "@mileniumhq/paperapi";
import { packages as packageApi } from "../../service/api";
import { PANEL_ID } from "../../service/types";
import { InstallerStillRunningError, runInstallerProcess, stopLeftoverInstaller, type InstallerRun } from "../../service/installerProcess";
import { unlessMissing } from "../../service/failures";
import { assertSteamcmdRuns } from "./runnable";
import { t } from "../../lang";

// SteamCMD, shared by every server of the panel: Workshop items and whole
// dedicated servers (`installApp`). Origami's `steamcmd` package
// is Valve's bootstrap; SteamCMD updates itself into its own folder, so it is
// copied into a workspace the panel owns and run from there, never from the
// package store. Its HOME is the workspace too, keeping it away from the
// user's own Steam. One run at a time: SteamCMD's state is not shareable.

export const STEAMCMD_PROC_ID = "steamcmd";
const PACKAGE = "steamcmd";
/** a first run downloads SteamCMD's own update before the item */
const TIMEOUT_MS = 30 * 60_000;
/** a dedicated server is gigabytes; a slow connection takes hours */
const APP_TIMEOUT_MS = 6 * 60 * 60_000;
const ID = /^[1-9]\d{0,19}$/;
/** the branch every Steam app has, and SteamCMD installs unless told another */
const PUBLIC_BRANCH = "public";
/** A branch as SteamCMD's `-beta` takes it; unset is the public one. */
function branchName(branch: string | undefined): string {
    if (branch === undefined) return PUBLIC_BRANCH;
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(branch)) throw new Error(t("games.steam.steamcmd.notBranch", { branch }));
    return branch;
}

// one SteamCMD run at a time
const serialized = new SerialQueue().run;

/** the panel's own SteamCMD folder, in its storage beside the servers; a test hands its own */
export const STEAM_FOLDER = ".steam";
const workspace = (own?: string) => (own ? Promise.resolve(own) : rawFiles.getPath(STEAM_FOLDER, PANEL_ID));

function bootstrapName(platform = process.platform): string {
    if (platform === "win32") return "steamcmd.exe";
    if (platform === "linux" || platform === "darwin") return "steamcmd.sh";
    throw new Error(t("games.steam.steamcmd.noPlatform", { platform }));
}

/** the 32-bit program steamcmd.sh starts on Linux */
const LINUX_PROGRAM = path.join("linux32", "steamcmd");

/** Installs the package when missing and copies its bootstrap into the workspace once; on Linux, checks that it can run here. */
async function prepare(own?: string): Promise<{ command: string; root: string; home: string }> {
    const root = await workspace(own);
    const bin = path.join(root, "steamcmd");
    const command = path.join(bin, bootstrapName());
    const present = (await unlessMissing(fs.stat(command), null))?.isFile() &&
        (process.platform !== "linux" || (await unlessMissing(fs.stat(path.join(bin, LINUX_PROGRAM)), null)) !== null);
    if (!present) {
        if (!(await packageApi.isInstalled(PACKAGE))) await packageApi.download(PACKAGE);
        const source = path.join(await packageApi.getPath(PACKAGE), "bin");
        await fs.rm(bin, { recursive: true, force: true });
        await fs.mkdir(root, { recursive: true });
        await fs.cp(source, bin, { recursive: true });
        if (process.platform !== "win32") await fs.chmod(command, 0o755);
    }
    if (process.platform === "linux") await assertSteamcmdRuns(bin);
    const home = path.join(root, "home");
    await fs.mkdir(home, { recursive: true });
    return { command, root, home };
}

const ANSI = /\x1b\[[0-9;]*m/g;

/** SteamCMD on Windows after updating itself: "Update complete, launching..." */
const SELF_UPDATED = 7;

/**
 * SteamCMD on Windows updates itself in place, then exits with 7 and hands
 * the rest of its commands to a relaunched copy nobody watches: a download
 * would finish unseen and be reported failed. A run that only quits takes
 * the update first, so the real run is the one watched. Linux's steamcmd.sh
 * restarts itself and needs none of this.
 */
export async function takeSelfUpdate(run: Runner, command: string, home: string, platform = process.platform): Promise<void> {
    if (platform !== "win32") return;
    for (let attempt = 0; attempt < 3; attempt++) {
        const result = await run({ id: STEAMCMD_PROC_ID, command, args: ["+quit"], cwd: path.dirname(command), env: { HOME: home }, timeoutMs: TIMEOUT_MS });
        if (result.exitCode === 0) return;
        if (result.exitCode !== SELF_UPDATED) {
            const tail = result.tail.map(l => l.replace(ANSI, "")).slice(-8).join("\n");
            throw new Error(t("games.steam.steamcmd.couldNotStart", { code: String(result.exitCode) }) + (tail ? `\n${tail}` : ""));
        }
    }
    throw new Error(t("games.steam.steamcmd.selfUpdateLoop"));
}

/** What SteamCMD said about each item; null when it said nothing about one. */
export function parseDownloads(lines: string[], ids: readonly string[]): Map<string, { ok: true; path: string } | { ok: false; reason: string }> {
    const results = new Map<string, { ok: true; path: string } | { ok: false; reason: string }>();
    for (const raw of lines) {
        const line = raw.replace(ANSI, "");
        const success = /Success\. Downloaded item (\d+) to "([^"]+)"/.exec(line);
        if (success && ids.includes(success[1]!)) results.set(success[1]!, { ok: true, path: success[2]! });
        const failure = /ERROR! Download item (\d+) failed \(([^)]*)\)/.exec(line);
        if (failure && ids.includes(failure[1]!)) results.set(failure[1]!, { ok: false, reason: failure[2]! });
    }
    return results;
}

export type Runner = (run: InstallerRun) => Promise<{ exitCode: number; tail: string[] }>;

/**
 * Downloads Workshop items anonymously and returns each item's folder.
 * Every item must be confirmed by SteamCMD's output and exist on disk;
 * anything else fails the whole download, naming the item.
 */
export function downloadWorkshopItems(appId: number, ids: readonly string[], options: { onLine?: (line: string) => void; runner?: Runner; workspace?: string } = {}): Promise<Map<string, string>> {
    if (ids.length === 0) throw new Error(t("games.steam.steamcmd.chooseWorkshopItem"));
    for (const id of ids) if (!ID.test(id)) throw new Error(t("games.steam.workshop.notItemId", { id }));
    return serialized(async () => {
        const { command, root, home } = await prepare(options.workspace);
        const target = path.join(root, "workshop");
        await fs.mkdir(target, { recursive: true });
        // a service restart can leave a run behind; it holds the workspace. A
        // runner handed in owns its own processes
        if (!options.runner) await stopLeftoverInstaller(processApi, undefined, undefined, STEAMCMD_PROC_ID);
        const lines: string[] = [];
        const run = options.runner ?? ((r: InstallerRun) => runInstallerProcess(r, processApi));
        await takeSelfUpdate(run, command, home);
        const result = await run({
            id: STEAMCMD_PROC_ID,
            command,
            // force_install_dir must come before login
            args: ["+force_install_dir", target, "+login", "anonymous", ...ids.flatMap(id => ["+workshop_download_item", String(appId), id]), "+quit"],
            cwd: path.dirname(command),
            env: { HOME: home },
            timeoutMs: TIMEOUT_MS,
            onLine: line => { lines.push(line); options.onLine?.(line.replace(ANSI, "")); },
        });
        const outcome = parseDownloads(lines, ids);
        const folders = new Map<string, string>();
        const problems: string[] = [];
        for (const id of ids) {
            const item = outcome.get(id);
            const folder = path.join(target, "steamapps", "workshop", "content", String(appId), id);
            if (!item) problems.push(t("games.steam.steamcmd.noReport", { id }));
            else if (!item.ok) problems.push(t("games.steam.steamcmd.itemFailed", { id, reason: item.reason || t("games.steam.steamcmd.downloadFailedReason") }));
            else if (!(await unlessMissing(fs.stat(folder), null))?.isDirectory()) problems.push(t("games.steam.steamcmd.noFiles", { id }));
            else folders.set(id, folder);
        }
        if (problems.length > 0 || result.exitCode !== 0) {
            const tail = result.tail.map(l => l.replace(ANSI, "")).slice(-8).join("\n");
            throw new Error((result.exitCode !== 0 ? t("games.steam.steamcmd.workshopFailedExit", { code: String(result.exitCode), problems: problems.join("; ") }) : t("games.steam.steamcmd.workshopFailed", { problems: problems.join("; ") })) + (tail ? `\n${tail}` : ""));
        }
        return folders;
    });
}

/** What an app download is doing, by SteamCMD's progress lines. */
export interface AppProgress {
    /** "preparing" is getting ready to download: checking the files already there, then making room for the new ones; its percent is not the download's */
    stage: "preparing" | "downloading" | "verifying";
    percent: number;
    bytes: { done: number; total: number };
}

/** SteamCMD's progress through an app download: "Update state (0x61) downloading, progress: 12.34 (119 / 970)". */
export function parseAppProgress(line: string): AppProgress | null {
    const match = /Update state \(0x[0-9a-f]+\) (downloading|verifying install|verifying update|preallocating|reconfiguring|committing)[^,]*, progress: ([\d.]+) \((\d+) \/ (\d+)\)/i.exec(line.replace(ANSI, ""));
    if (!match) return null;
    const state = match[1]!.toLowerCase();
    // "verifying install" checks the files already there, before anything downloads;
    // "verifying update" checks what was just downloaded
    const stage = state === "verifying update" ? "verifying" : state === "verifying install" || state === "preallocating" || state === "reconfiguring" ? "preparing" : "downloading";
    return { stage, percent: Math.max(0, Math.min(100, Number(match[2]))), bytes: { done: Number(match[3]), total: Number(match[4]) } };
}

/** Did SteamCMD confirm the app installed? Its exit code alone does not say. */
export function parseAppResult(lines: readonly string[], appId: number): { ok: true } | { ok: false; reason: string } | null {
    for (const raw of [...lines].reverse()) {
        const line = raw.replace(ANSI, "");
        if (new RegExp(`Success! App '${appId}' (fully installed|already up to date)`).test(line)) return { ok: true };
        const error = new RegExp(`ERROR! Failed to install app '${appId}' \\(([^)]*)\\)|Error! App '${appId}' state is (0x[0-9a-f]+)[^\\n]*`, "i").exec(line);
        if (error) return { ok: false, reason: error[1] ?? t("games.steam.steamcmd.state", { state: String(error[2]) }) };
    }
    return null;
}

/**
 * SteamCMD's 64-bit Steam client library. Dedicated servers that log in to
 * Steam load it from ~/.steam/sdk64; they do not ship it themselves.
 */
export async function steamClientLibrary(own?: string): Promise<string> {
    if (process.platform !== "linux") throw new Error(t("games.steam.steamcmd.notLinux", { platform: process.platform }));
    const { command } = await prepare(own);
    const library = path.join(path.dirname(command), "linux64", "steamclient.so");
    await fs.access(library).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") throw new Error(t("games.steam.steamcmd.noClientLibrary"));
        throw err;
    });
    return library;
}

/** The build SteamCMD installed, from the app manifest it leaves in the folder; null before any install. */
export async function installedBuild(appId: number, dir: string): Promise<string | null> {
    const text = await unlessMissing(fs.readFile(path.join(dir, "steamapps", `appmanifest_${appId}.acf`), "utf8"), null);
    if (text === null) return null;
    const build = /"buildid"\s+"(\d+)"/.exec(text)?.[1];
    if (!build) throw new Error(t("games.steam.steamcmd.noBuild", { appId: String(appId) }));
    return build;
}

type VdfNode = string | Map<string, VdfNode>;
type VdfToken = { brace: "{" | "}" } | { text: string };

/** Valve's text format (KeyValues): quoted keys with a quoted value or a braced block of more. */
function parseVdfBlock(text: string): Map<string, VdfNode> {
    const pattern = /\s*(?:"((?:[^"\\]|\\.)*)"|([{}]))/y;
    const next = (): VdfToken => {
        const match = pattern.exec(text);
        if (!match) throw new Error(t("games.steam.steamcmd.infoCutShort"));
        return match[2] ? { brace: match[2] as "{" | "}" } : { text: match[1]!.replace(/\\(.)/g, "$1") };
    };
    const block = (): Map<string, VdfNode> => {
        const entries = new Map<string, VdfNode>();
        for (;;) {
            const key = next();
            if ("brace" in key) {
                if (key.brace === "}") return entries;
                throw new Error(t("games.steam.steamcmd.infoStrayBrace"));
            }
            const value = next();
            if ("text" in value) entries.set(key.text, value.text);
            else if (value.brace === "{") entries.set(key.text, block());
            else throw new Error(t("games.steam.steamcmd.infoNoValue", { key: key.text }));
        }
    };
    const open = next();
    if (!("brace" in open) || open.brace !== "{") throw new Error(t("games.steam.steamcmd.infoNoBlock"));
    return block();
}

/** The block `+app_info_print` printed for the app; SteamCMD's own log lines surround it. */
function appInfo(lines: readonly string[], appId: number): Map<string, VdfNode> {
    const clean = lines.map(l => l.replace(ANSI, ""));
    const start = clean.findIndex((l, i) => l.trim() === `"${appId}"` && clean[i + 1]?.trim() === "{");
    if (start < 0) throw new Error(t("games.steam.steamcmd.noInfo", { appId: String(appId) }));
    return parseVdfBlock(clean.slice(start + 1).join("\n"));
}
const child = (node: VdfNode | undefined, key: string) => (node instanceof Map ? node.get(key) : undefined);

/**
 * The newest build of an app on a branch, from what `+app_info_print`
 * printed: in the app's block, depots, branches, the branch, buildid.
 * Throws when the output holds none.
 */
export function parseLatestBuild(lines: readonly string[], appId: number, branch = PUBLIC_BRANCH): string {
    const id = child(child(child(appInfo(lines, appId).get("depots"), "branches"), branch), "buildid");
    if (typeof id !== "string" || !/^\d+$/.test(id)) throw new Error(t("games.steam.steamcmd.noBranchBuild", { branch, appId: String(appId) }));
    return id;
}

/** Steam's name for this computer's system in a depot's oslist. */
const STEAM_OS: Partial<Record<NodeJS.Platform, string>> = { linux: "linux", win32: "windows", darwin: "macos" };

/**
 * The bytes an install of the branch takes on `platform`, from what
 * `+app_info_print` printed: every depot of the app's own for that system
 * (none of another app's, another system's, another language's or a
 * low-violence cut), each at its manifest for the branch. It is the total
 * SteamCMD counts its download toward. Throws when the output lists none.
 */
export function parseAppSize(lines: readonly string[], appId: number, branch = PUBLIC_BRANCH, platform: NodeJS.Platform = process.platform): number {
    const os = STEAM_OS[platform];
    if (!os) throw new Error(t("games.steam.steamcmd.noServersFor", { platform }));
    const depots = appInfo(lines, appId).get("depots");
    let total = 0;
    let found = false;
    if (depots instanceof Map) {
        for (const depot of depots.values()) {
            const config = child(depot, "config");
            const oslist = child(config, "oslist");
            if (typeof oslist === "string" && oslist && !oslist.split(",").includes(os)) continue;
            const language = child(config, "language");
            if ((typeof language === "string" && language) || child(config, "lowviolence") === "1") continue;
            const size = child(child(child(depot, "manifests"), branch), "size");
            if (typeof size !== "string" || !/^\d+$/.test(size)) continue;
            total += Number(size);
            found = true;
        }
    }
    if (!found) throw new Error(t("games.steam.steamcmd.noBranchFiles", { branch, appId: String(appId), os }));
    return total;
}

/** Runs `+app_info_print` for the app and reads what it printed; throws `what` with SteamCMD's last lines when it can't. */
function readAppInfo<T>(appId: number, options: { runner?: Runner; workspace?: string }, what: string, read: (lines: readonly string[]) => T): Promise<T> {
    return serialized(async () => {
        const { command, home } = await prepare(options.workspace);
        if (!options.runner) await stopLeftoverInstaller(processApi, undefined, undefined, STEAMCMD_PROC_ID);
        const run = options.runner ?? ((r: InstallerRun) => runInstallerProcess(r, processApi));
        await takeSelfUpdate(run, command, home);
        const lines: string[] = [];
        const result = await run({
            id: STEAMCMD_PROC_ID,
            command,
            args: ["+login", "anonymous", "+app_info_update", "1", "+app_info_print", String(appId), "+quit"],
            cwd: path.dirname(command),
            env: { HOME: home },
            timeoutMs: TIMEOUT_MS,
            onLine: line => { lines.push(line); },
        });
        try {
            if (result.exitCode !== 0) throw new Error(t("games.steam.steamcmd.exited", { code: String(result.exitCode) }));
            return read(lines);
        } catch (err) {
            const tail = result.tail.map(l => l.replace(ANSI, "")).slice(-8).join("\n");
            throw new Error(`${what}: ${(err as Error).message}${tail ? `\n${tail}` : ""}`);
        }
    });
}

/**
 * The newest build of a Steam app on a branch (the public one unless named),
 * asked of Steam anonymously. It waits for any install in progress:
 * SteamCMD's state is not shareable.
 */
export function latestBuild(appId: number, options: { runner?: Runner; workspace?: string; branch?: string } = {}): Promise<string> {
    if (!Number.isInteger(appId) || appId <= 0) throw new Error(`Not a Steam app id: ${appId}`);
    const branch = branchName(options.branch);
    return readAppInfo(appId, options, t("games.steam.steamcmd.readNewestFailed", { appId: String(appId) }), (lines) => parseLatestBuild(lines, appId, branch));
}

/** How many bytes an install of a Steam app on a branch takes on this computer, asked of Steam as latestBuild is. */
export function appSize(appId: number, options: { runner?: Runner; workspace?: string; branch?: string } = {}): Promise<number> {
    if (!Number.isInteger(appId) || appId <= 0) throw new Error(`Not a Steam app id: ${appId}`);
    const branch = branchName(options.branch);
    return readAppInfo(appId, options, t("games.steam.steamcmd.readSizeFailed", { appId: String(appId) }), (lines) => parseAppSize(lines, appId, branch));
}

/** SteamCMD putting a downloaded update in place: from here the install is being changed. */
const COMMITTING = /Update state \(0x[0-9a-f]+\) committing/i;

/**
 * Installs or updates a Steam dedicated server anonymously into `dir` and
 * returns the build installed: the public branch's, or the named branch's
 * (`-beta`). Only SteamCMD's own success line counts; a download it does not
 * confirm fails, quoting its last lines. A `signal` that aborts stops SteamCMD
 * and removes what it downloaded, leaving the install as it was; once SteamCMD
 * is committing the update into the install, it is never stopped halfway.
 */
export function installApp(appId: number, dir: string, options: { onProgress?: (progress: AppProgress) => void; onLine?: (line: string) => void; runner?: Runner; workspace?: string; branch?: string; signal?: AbortSignal } = {}): Promise<string> {
    if (!Number.isInteger(appId) || appId <= 0) throw new Error(`Not a Steam app id: ${appId}`);
    const branch = branchName(options.branch);
    if (!path.isAbsolute(dir)) throw new Error("A Steam app installs into an absolute folder");
    const { signal } = options;
    return serialized(async () => {
        signal?.throwIfAborted();
        // the caller's stop reaches SteamCMD only until it commits
        const stop = new AbortController();
        let committing = false;
        const onStop = () => { if (!committing) stop.abort(signal!.reason); };
        signal?.addEventListener("abort", onStop, { once: true });
        try {
            return await install(stop.signal, () => { committing = true; });
        } catch (err) {
            if (stop.signal.aborted && !(err instanceof InstallerStillRunningError)) {
                // SteamCMD stages a download before it commits it: the staged part goes, the install stays as it was
                for (const part of ["downloading", "temp"]) await fs.rm(path.join(dir, "steamapps", part, String(appId)), { recursive: true, force: true });
            }
            throw err;
        } finally {
            signal?.removeEventListener("abort", onStop);
        }
    });

    async function install(stop: AbortSignal, onCommit: () => void): Promise<string> {
        const { command, home } = await prepare(options.workspace);
        await fs.mkdir(dir, { recursive: true });
        if (!options.runner) await stopLeftoverInstaller(processApi, undefined, undefined, STEAMCMD_PROC_ID);
        const run = options.runner ?? ((r: InstallerRun) => runInstallerProcess(r, processApi));
        await takeSelfUpdate(run, command, home);
        const attempt = async () => {
            const lines: string[] = [];
            const result = await run({
                id: STEAMCMD_PROC_ID,
                command,
                args: ["+force_install_dir", dir, "+login", "anonymous", "+app_update", String(appId), ...(branch === PUBLIC_BRANCH ? [] : ["-beta", branch]), "validate", "+quit"],
                cwd: path.dirname(command),
                env: { HOME: home },
                timeoutMs: APP_TIMEOUT_MS,
                signal: stop,
                onLine: line => {
                    lines.push(line);
                    if (COMMITTING.test(line)) onCommit();
                    const progress = parseAppProgress(line);
                    if (progress) options.onProgress?.(progress);
                    options.onLine?.(line.replace(ANSI, ""));
                },
            });
            return { result, outcome: parseAppResult(lines, appId) };
        };
        let { result, outcome } = await attempt();
        // a SteamCMD that has never fetched the app's configuration answers
        // its first app_update with "Missing configuration"; the second run has it
        if (outcome && !outcome.ok && outcome.reason === "Missing configuration") ({ result, outcome } = await attempt());
        if (!outcome?.ok || result.exitCode !== 0) {
            const reason = outcome && !outcome.ok ? outcome.reason : t("games.steam.steamcmd.notConfirmed");
            const tail = result.tail.map(l => l.replace(ANSI, "")).slice(-8).join("\n");
            throw new Error((result.exitCode !== 0 ? t("games.steam.steamcmd.downloadFailedExit", { appId: String(appId), reason, code: String(result.exitCode) }) : t("games.steam.steamcmd.downloadFailed", { appId: String(appId), reason })) + (tail ? `\n${tail}` : ""));
        }
        const build = await installedBuild(appId, dir);
        if (!build) throw new Error(t("games.steam.steamcmd.noManifest", { appId: String(appId) }));
        return build;
    }
}

/** Removes downloaded items from the workspace once their files are copied out. */
export async function discardWorkshopItems(appId: number, ids: readonly string[], own?: string): Promise<void> {
    const root = await workspace(own);
    for (const id of ids) {
        if (!ID.test(id)) throw new Error(t("games.steam.workshop.notItemId", { id }));
        await fs.rm(path.join(root, "workshop", "steamapps", "workshop", "content", String(appId), id), { recursive: true, force: true });
    }
}
