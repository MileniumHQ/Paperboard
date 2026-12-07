// Self-update resource owner. The publisher signs the archive digest, not
// the extracted executable (scripts/publish/binaries.ts stageReleaseAssets).
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { extractArchive, packageArchiveSuffix } from "../engine/archives";
import { hashFile, writeJsonAtomicSync } from "../core/storage";
import { streamToFileWithProgress } from "./download";
import { RELEASE_PUBLIC_KEY, releaseMessage, verifyRelease } from "@mileniumhq/release";
import { hostPlatformKey } from "./packageChecksum";
import { errorMessage } from "@mileniumhq/paperapi/errors";

export interface CraneRelease {
    downloadUrl: string;
    version: string;
    sha256: string;
    signature: unknown;
    execPath: string;
    releaseKey?: string;
}

interface PendingCraneUpdate {
    version: string;
    binarySha256: string;
}

function readPending(execPath: string): PendingCraneUpdate | null {
    const directory = `${execPath}.update`;
    if (!fs.existsSync(directory)) return null;
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid daemon update directory");
    const stateFile = path.join(directory, "state.json");
    // The downloader creates this directory before it can write a record.
    // No executable mutation happens until the record exists.
    if (!fs.existsSync(stateFile)) return null;
    if (fs.statSync(stateFile).size > 4096) throw new Error("Invalid daemon update record size");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (typeof state?.version !== "string" || !state.version ||
        typeof state.binarySha256 !== "string" || !/^[a-f0-9]{64}$/.test(state.binarySha256)) {
        throw new Error("Invalid daemon update record");
    }
    return state;
}

// One confirmation at a time: the daemon confirms as it starts and again
// as a host asks system:info, and a second one run alongside would find the
// parked folder half removed. One after another, the later finds it gone.
let confirming: Promise<unknown> = Promise.resolve();

// Called while the new daemon answers an authenticated host's
// system:info. The old daemon's version cannot acknowledge a newer release.
// A matching version AND installed bytes are required before parking ends.
export function confirmCraneUpdate(execPath: string, runningVersion: string): Promise<boolean> {
    const run = confirming.then(() => confirmOnce(execPath, runningVersion));
    // quiet: each caller hears its own failure; the next still runs
    confirming = run.catch(() => undefined);
    return run;
}

async function confirmOnce(execPath: string, runningVersion: string): Promise<boolean> {
    const pending = readPending(execPath);
    if (!pending || pending.version !== runningVersion) return false;
    if (await hashFile(execPath, "sha256") !== pending.binarySha256) throw new Error("Daemon update executable changed before confirmation");
    await fs.promises.rm(`${execPath}.update`, { recursive: true });
    return true;
}

// Puts the parked executable back when an install fails after the swap.
// The rename is atomic; recovery bytes are never erased if it fails.
async function restoreCraneUpdate(execPath: string): Promise<void> {
    const directory = `${execPath}.update`;
    const previous = path.join(directory, "previous");
    if (fs.existsSync(previous)) await fs.promises.rename(previous, execPath);
    await fs.promises.rm(directory, { recursive: true, force: true });
}

// how long the replacement gets to start and print its version
const REPLACEMENT_PROBE_TIMEOUT_MS = 30_000;

// The replacement must start on this computer before it takes the place of
// the running executable. `--version` evaluates the whole compiled bundle
// (the CLI imports the server), so a binary for the wrong CPU, one missing a
// system library or one that throws while loading is refused here, while the
// running daemon still owns the path and nothing needs restoring.
async function probeReplacement(file: string, version: string): Promise<void> {
    const refused = (how: string, why: string) => new Error(`Refusing update: the ${version} daemon does not start on this computer (${how}): ${why}`);
    const reported = await new Promise<string>((resolve, reject) => {
        // a file the system can't execute at all fails the spawn itself
        try {
            execFile(file, ["--version"], { timeout: REPLACEMENT_PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
                if (err) {
                    const why = String(stderr).trim() || err.message;
                    const how = err.killed ? `did not answer within ${REPLACEMENT_PROBE_TIMEOUT_MS / 1000}s` : `exited with ${err.code ?? err.signal}`;
                    reject(refused(how, why));
                    return;
                }
                resolve(String(stdout).trim());
            });
        } catch (err) {
            reject(refused("could not be run", errorMessage(err)));
        }
    });
    if (reported !== version) {
        throw new Error(`Refusing update: the binary signed as ${version} reports version ${reported || "(nothing)"}`);
    }
}

// the install under way for each executable: a second app updating the same
// computer to the same release gets the first's outcome, not an error
const installing = new Map<string, { version: string; done: Promise<void> }>();

/**
 * Puts a signed release in place of the executable and parks the old one.
 * The new binary runs from the daemon's next start; its own system:info
 * confirms it (confirmCraneUpdate). Resolves at once when that release
 * already waits for its start.
 */
export function installCraneRelease(release: CraneRelease): Promise<void> {
    const current = installing.get(release.execPath);
    if (current) {
        if (current.version !== release.version) {
            return Promise.reject(new Error(`Refusing update: Paperboard Server ${current.version} is being installed`));
        }
        return current.done;
    }
    const done = installOnce(release).finally(() => installing.delete(release.execPath));
    installing.set(release.execPath, { version: release.version, done });
    return done;
}

async function installOnce(release: CraneRelease): Promise<void> {
    if (!verifyRelease(releaseMessage.crane(release.version, release.sha256), release.signature, release.releaseKey ?? RELEASE_PUBLIC_KEY)) {
        throw new Error("Refusing update: the binary is not signed by the Paperboard release key");
    }
    // Windows cannot replace a running executable
    if (process.platform === "win32") throw new Error("Self-update is not supported on Windows yet");
    const name = `papercrane-${hostPlatformKey()}`;
    if (packageArchiveSuffix(release.downloadUrl) !== ".tar.gz") throw new Error("Expected a published crane .tar.gz archive");

    // already in place, waiting for the restart that starts it
    const pending = readPending(release.execPath);
    if (pending?.version === release.version) return;
    if (pending) throw new Error(`Refusing update: Paperboard Server ${pending.version} is installed and waits for a restart`);

    // Exclusive, fixed per executable: at most one download/replacement and
    // one parked release. A retry cannot overwrite unconfirmed recovery bytes.
    const directory = `${release.execPath}.update`;
    await fs.promises.mkdir(directory, { mode: 0o700 });
    try {
        const archive = path.join(directory, "release.tar.gz");
        const contents = path.join(directory, "contents");
        const replacement = path.join(directory, "replacement");
        await streamToFileWithProgress(release.downloadUrl, archive, undefined, undefined, release.sha256);
        // Reuse the bounded scanner and member classifier; no second tar policy.
        await extractArchive(archive, contents);
        const expected = path.join(contents, name);
        if (!fs.existsSync(expected) || !fs.lstatSync(expected).isFile() || fs.lstatSync(expected).size === 0) {
            throw new Error(`Archive does not contain the expected crane binary ${name}`);
        }
        await fs.promises.rename(expected, replacement);
        await fs.promises.chmod(replacement, 0o755);
        const binarySha256 = await hashFile(replacement, "sha256");
        await probeReplacement(replacement, release.version);
        await fs.promises.rm(contents, { recursive: true });
        await fs.promises.unlink(archive);
        writeJsonAtomicSync(path.join(directory, "state.json"), { version: release.version, binarySha256 }, { mode: 0o600 });
        // Park the old inode without opening a missing-executable window.
        // Both paths are beside the executable, so the replacement is atomic.
        await fs.promises.link(release.execPath, path.join(directory, "previous"));
        await fs.promises.rename(replacement, release.execPath);
    } catch (err) {
        try {
            await restoreCraneUpdate(release.execPath);
        } catch (rollbackError) {
            throw new AggregateError([err, rollbackError], "Daemon update failed and could not restore the previous executable");
        }
        throw err;
    }
}
