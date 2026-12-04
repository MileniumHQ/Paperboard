// A Paperboard installed from its own .deb or .rpm updates itself: it
// downloads the new package, keeps it only if it matches the release's
// SHA256SUMS, and installs it through pkexec with the system's own tool.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { LinuxPackageUpdater, packageInstallCommand, pkexecFailure } from "../../src/main/linuxPackageUpdater";
import { tempDir } from "../platform/app/support/temp";

const FILE = "paperboard-linux-x64.deb";
const PACKAGE = "the new package";

let server: http.Server;
let base: string;
let sums: string;
let feedVersion: string;
let dir: string;
let packageRequests: number;
/** each request's base ("pb" or "mirror") and file */
let requests: string[];
/** runs as the feed is served */
let onFeed: (() => void) | null;

beforeEach(async () => {
    dir = tempDir("package-update");
    feedVersion = "9.0.0";
    packageRequests = 0;
    requests = [];
    onFeed = null;
    sums = `${crypto.createHash("sha256").update(PACKAGE).digest("hex")}  ${FILE}\n`;
    server = http.createServer((req, res) => {
        // the release is at /pb and at a mirror's /mirror
        const [, prefix, ...rest] = (req.url ?? "").split("/");
        const file = rest.join("/");
        if (prefix !== "pb" && prefix !== "mirror") {
            res.writeHead(404);
            return void res.end();
        }
        requests.push(`${prefix} ${file}`);
        if (file === "latest-linux.yml") {
            onFeed?.();
            return void res.end(`version: ${feedVersion}\npath: x\nsha512: x\nfiles: []\n`);
        }
        if (file === "SHA256SUMS") return void res.end(sums);
        if (file === `latest/${FILE}`) {
            packageRequests++;
            return void res.end(PACKAGE);
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/pb`;
});

afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

function updater(downloadBase: () => string = () => base): { updater: LinuxPackageUpdater; events: string[] } {
    const events: string[] = [];
    const u = new LinuxPackageUpdater({
        currentVersion: "1.0.0",
        feed: "latest-linux.yml",
        downloadBase,
        file: FILE,
        type: "deb",
        downloadDir: path.join(dir, "downloads"),
        which: () => true,
    });
    for (const event of ["update-available", "update-not-available", "update-downloaded"]) u.on(event, () => events.push(event));
    return { updater: u, events };
}

describe("a .deb or .rpm Paperboard updates itself", () => {
    test("a newer release downloads and is kept once it matches its checksum", async () => {
        const { updater: u, events } = updater();
        await (await u.checkForUpdates()).downloadPromise;
        expect(events).toEqual(["update-available", "update-downloaded"]);
        expect(fs.readFileSync(path.join(dir, "downloads", FILE), "utf8")).toBe(PACKAGE);
    });

    test("the Updates endpoint is read at each check, and one update takes its feed, sums and package from one place", async () => {
        let endpoint = base;
        const mirror = base.replace(/\/pb$/, "/mirror");
        const { updater: u } = updater(() => endpoint);
        // changed in Settings while the first update reads its feed: that update stays where it started
        onFeed = () => {
            endpoint = mirror;
        };
        await (await u.checkForUpdates()).downloadPromise;
        expect(requests).toEqual(["pb latest-linux.yml", "pb SHA256SUMS", `pb latest/${FILE}`]);
        // the next check goes to the new place
        onFeed = null;
        requests = [];
        feedVersion = "9.1.0";
        await (await u.checkForUpdates()).downloadPromise;
        expect(requests).toEqual(["mirror latest-linux.yml", "mirror SHA256SUMS", `mirror latest/${FILE}`]);
    });

    test("a release already downloaded is not downloaded again by the next check", async () => {
        const { updater: u, events } = updater();
        await (await u.checkForUpdates()).downloadPromise;
        expect((await u.checkForUpdates()).downloadPromise).toBeNull();
        expect(packageRequests).toBe(1);
        expect(events).toEqual(["update-available", "update-downloaded", "update-downloaded"]);
        // a newer release than the one waiting downloads
        feedVersion = "9.1.0";
        await (await u.checkForUpdates()).downloadPromise;
        expect(packageRequests).toBe(2);
    });

    test("a package that doesn't match its checksum is thrown away, never installed", async () => {
        sums = `${"0".repeat(64)}  ${FILE}\n`;
        const { updater: u, events } = updater();
        const { downloadPromise } = await u.checkForUpdates();
        await expect(downloadPromise!).rejects.toThrow("doesn't match its checksum");
        expect(events).toEqual(["update-available"]);
        expect(fs.readdirSync(path.join(dir, "downloads"))).toEqual([]);
        await expect(u.install()).rejects.toThrow("No app update has been downloaded");
    });

    test("a package changed after its check is refused before root installs it, and downloads again", async () => {
        // a pkexec of the test's own that says whether it ran
        const bin = path.join(dir, "bin");
        const ran = path.join(dir, "pkexec-ran");
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, "pkexec"), `#!/bin/sh\ntouch ${JSON.stringify(ran)}\n`, { mode: 0o755 });
        const previousPath = process.env.PATH;
        process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
        try {
            const { updater: u } = updater();
            await (await u.checkForUpdates()).downloadPromise;
            // another program of this user swaps the waiting package
            fs.writeFileSync(path.join(dir, "downloads", FILE), "something else");
            await expect(u.install()).rejects.toThrow("changed since it was checked");
            expect(fs.existsSync(ran)).toBe(false);
            expect(fs.readdirSync(path.join(dir, "downloads"))).toEqual([]);
            await (await u.checkForUpdates()).downloadPromise;
            expect(packageRequests).toBe(2);
            await u.install();
            expect(fs.existsSync(ran)).toBe(true);
        } finally {
            process.env.PATH = previousPath;
        }
    });

    test("it installs with the system's own tool through pkexec, and says why when it can't", () => {
        const has = (...cmds: string[]) => (cmd: string) => cmds.includes(cmd);
        expect(packageInstallCommand("deb", "/d/p.deb", has("pkexec", "apt-get", "dpkg"))).toEqual(["pkexec", "apt-get", "install", "-y", "/d/p.deb"]);
        expect(packageInstallCommand("rpm", "/d/p.rpm", has("pkexec", "dnf"))).toEqual(["pkexec", "dnf", "install", "-y", "/d/p.rpm"]);
        expect(packageInstallCommand("rpm", "/d/p.rpm", has("pkexec", "zypper"))).toEqual(["pkexec", "zypper", "--non-interactive", "install", "--allow-unsigned-rpm", "/d/p.rpm"]);
        // without pkexec, or without a tool for the package, the person installs it
        expect(packageInstallCommand("deb", "/d/p.deb", has("apt-get"))).toBeNull();
        expect(packageInstallCommand("rpm", "/d/p.rpm", has("pkexec", "apt-get"))).toBeNull();
        expect(pkexecFailure(126, "apt-get")).toContain("didn't give permission");
        expect(pkexecFailure(100, "apt-get")).toContain("apt-get stopped with code 100");
    });
});
