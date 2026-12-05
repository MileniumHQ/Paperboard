// Updates a Paperboard installed from its own .deb or .rpm, the way
// electron-updater updates every other install: the new package downloads
// in the background, and "Restart to update" installs it and starts the new
// version. Installing a system package needs root, so the install runs
// through pkexec, which asks for the person's password the way the
// desktop's software center does.
//
// The package is checked against the release's SHA256SUMS (the list the
// install scripts read, packages/npx/install) before it is kept,
// and again right before root installs it: it waits in a folder this user
// can write to.
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { readCappedText, readUpdateFeed } from "./manualAppUpdater";

const MAX_STDERR_CHARS = 64 * 1024;
const MAX_PACKAGE_BYTES = 1024 * 1024 * 1024;

export type PackageType = "deb" | "rpm";

/** The command that installs a downloaded package, or null where this
 * machine has no tool for it. `which` answers whether a command exists. */
export function packageInstallCommand(type: PackageType, file: string, which: (cmd: string) => boolean): string[] | null {
    if (!which("pkexec")) return null;
    if (type === "deb") {
        if (which("apt-get")) return ["pkexec", "apt-get", "install", "-y", file];
        if (which("dpkg")) return ["pkexec", "dpkg", "-i", file];
        return null;
    }
    if (which("dnf")) return ["pkexec", "dnf", "install", "-y", file];
    if (which("zypper")) return ["pkexec", "zypper", "--non-interactive", "install", "--allow-unsigned-rpm", file];
    if (which("rpm")) return ["pkexec", "rpm", "-U", file];
    return null;
}

/** what pkexec's exit code means, for people */
export function pkexecFailure(code: number | null, tool: string): string {
    if (code === 126) return "The update wasn't installed: you didn't give permission to install it.";
    if (code === 127) return "The update wasn't installed: this computer couldn't ask you for permission (no authentication agent is running).";
    return `The update wasn't installed: ${tool} stopped with code ${code}.`;
}

/** whether a command is on PATH, as an executable file */
export function onPath(cmd: string, pathVar: string = process.env.PATH ?? ""): boolean {
    return pathVar.split(path.delimiter).some((dir) => {
        if (!dir) return false;
        const file = path.join(dir, cmd);
        // statSync without throwIfNoEntry answers undefined for a missing file
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        return Boolean(stat?.isFile() && (stat.mode & 0o111) !== 0);
    });
}

export interface LinuxPackageUpdaterOptions {
    currentVersion: string;
    /** the feed's file name under downloadBase */
    feed: string;
    /** the Updates endpoint, asked at each check */
    downloadBase: () => string;
    /** paperboard-linux-<arch>.<type> */
    file: string;
    type: PackageType;
    /** where the downloaded package waits to be installed */
    downloadDir: string;
    which: (cmd: string) => boolean;
}

export class LinuxPackageUpdater extends EventEmitter {
    private request: AbortController | null = null;
    private downloaded: { file: string; version: string; sha256: string } | null = null;

    constructor(private readonly opts: LinuxPackageUpdaterOptions) {
        super();
    }

    /** whether this machine can install the package itself */
    get canInstall(): boolean {
        return packageInstallCommand(this.opts.type, "x", this.opts.which) !== null;
    }

    async checkForUpdates(): Promise<{ downloadPromise: Promise<void> | null }> {
        const controller = new AbortController();
        this.request = controller;
        const settle = () => {
            if (this.request === controller) this.request = null;
        };
        // one base for the whole update: its feed, its sums and its package
        const base = this.opts.downloadBase();
        let feed: Awaited<ReturnType<typeof readUpdateFeed>>;
        try {
            feed = await readUpdateFeed(`${base}/${this.opts.feed}`, this.opts.currentVersion, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
        } catch (err) {
            settle();
            throw err;
        }
        const { info, newer } = feed;
        if (!newer) {
            settle();
            this.emit("update-not-available", info);
            return { downloadPromise: null };
        }
        // a release already downloaded and waiting for "Restart to update"
        // is not downloaded again
        const downloaded = this.downloaded;
        if (downloaded?.version === info.version && fs.existsSync(downloaded.file)) {
            settle();
            this.emit("update-downloaded", { version: info.version });
            return { downloadPromise: null };
        }
        this.emit("update-available", info);
        return { downloadPromise: this.download(base, info.version, controller).finally(settle) };
    }

    private async download(downloadBase: string, version: string, controller: AbortController): Promise<void> {
        const { file, downloadDir } = this.opts;
        const sums = await readCappedText(`${downloadBase}/SHA256SUMS`, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
        const expected = sums.split("\n").map((line) => line.trim().split(/\s+/)).find((parts) => parts[1] === file)?.[0];
        if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error(`The latest release lists no checksum for ${file}`);

        fs.mkdirSync(downloadDir, { recursive: true, mode: 0o755 });
        const target = path.join(downloadDir, file);
        const partial = `${target}.partial`;
        // the package manager reads it as its own user. Opened before the
        // download, not by the stream: a stream opens its file later, so a
        // download cut off first would create it after the cleanup below
        const out = fs.createWriteStream(partial, { fd: fs.openSync(partial, "w", 0o644) });
        // a download that fails at any point (the network, the size cap, a
        // full disk) leaves nothing behind
        try {
            const response = await fetch(`${downloadBase}/latest/${file}`, { signal: controller.signal });
            if (!response.ok || !response.body) throw new Error(`Could not download ${file}: HTTP ${response.status}`);
            const total = Number(response.headers.get("content-length")) || 0;
            const hash = createHash("sha256");
            const progress = (transferred: number) => {
                if (total) this.emit("download-progress", { percent: (transferred / total) * 100, transferred, total });
            };
            async function* count(source: AsyncIterable<Uint8Array>) {
                let transferred = 0;
                for await (const chunk of source) {
                    transferred += chunk.length;
                    if (transferred > MAX_PACKAGE_BYTES) throw new Error(`${file} is larger than a Paperboard package can be`);
                    hash.update(chunk);
                    progress(transferred);
                    yield chunk;
                }
            }
            await pipeline(response.body as unknown as AsyncIterable<Uint8Array>, count, out);
            const actual = hash.digest("hex");
            if (actual !== expected) throw new Error(`The downloaded ${file} doesn't match its checksum (expected ${expected}, got ${actual})`);
        } catch (err) {
            out.destroy();
            fs.rmSync(partial, { force: true });
            throw err;
        }
        fs.renameSync(partial, target);
        this.downloaded = { file: target, version, sha256: expected };
        this.emit("update-downloaded", { version });
    }

    /** Installs the downloaded package; resolves once it is installed. */
    async install(): Promise<void> {
        const downloaded = this.downloaded;
        if (!downloaded) throw new Error("No app update has been downloaded");
        const command = packageInstallCommand(this.opts.type, downloaded.file, this.opts.which);
        if (!command) throw new Error(`This computer has no way to install a .${this.opts.type} package itself`);
        const hash = createHash("sha256");
        await pipeline(fs.createReadStream(downloaded.file), hash);
        const actual = hash.digest("hex");
        if (actual !== downloaded.sha256) {
            this.downloaded = null;
            fs.rmSync(downloaded.file, { force: true });
            throw new Error(`The update wasn't installed: the downloaded ${path.basename(downloaded.file)} changed since it was checked (expected ${downloaded.sha256}, got ${actual}). It will download again.`);
        }
        const [bin, ...args] = command as [string, ...string[]];
        return new Promise((resolve, reject) => {
            const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
            let stderr = "";
            child.stderr.on("data", (chunk: Buffer) => {
                if (stderr.length < MAX_STDERR_CHARS) stderr += chunk.toString("utf8");
            });
            child.once("error", (err) => reject(new Error(`The update wasn't installed: couldn't run ${bin} (${err.message})`)));
            child.once("exit", (code) => {
                if (code === 0) {
                    fs.rmSync(downloaded.file, { force: true });
                    resolve();
                    return;
                }
                const detail = stderr.trim().split("\n").slice(-3).join(" ");
                reject(new Error(`${pkexecFailure(code, args[0] ?? bin)}${detail && code !== 126 ? ` ${detail}` : ""}`));
            });
        });
    }

    cancel(): void {
        this.request?.abort();
    }
}
