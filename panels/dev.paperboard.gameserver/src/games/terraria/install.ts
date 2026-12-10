import type { Server } from "../../service/server";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { loadZip } from "../../core/lazy";
import { installDownload } from "../download/install";

import { archiveFor, entrypoint, releaseFor, tmodloaderReleaseFor, TMODLOADER_ENTRYPOINT, type TerrariaSoftware } from "./catalog";
import { endpoint } from "../../lib/endpoints";

export async function unpackArchive(archive: Uint8Array, target: string, version: string, os: string): Promise<void> {
    const release = releaseFor(version);
    if (archive.length !== release.size || createHash("sha256").update(archive).digest("hex") !== release.sha256) throw new Error("Terraria archive size/SHA-256 mismatch; nothing was installed");
    const folder = entrypoint(os).split("/")[0]!;
    const prefix = `${release.directory}/${folder}/`;
    const { unzipSync } = await loadZip();
    const entries = unzipSync(archive, { filter: file => file.name.startsWith(prefix) });
    for (const [name, bytes] of Object.entries(entries)) {
        const relative = name.slice(prefix.length);
        if (!relative) continue;
        if (relative.split("/").some(p => p === ".." || p === ".") || relative.includes("\\") || path.isAbsolute(relative)) throw new Error(`Unsafe archive entry: ${name}`);
        const to = path.join(target, folder, relative);
        if (name.endsWith("/")) await fs.mkdir(to, { recursive: true });
        else { await fs.mkdir(path.dirname(to), { recursive: true }); await fs.writeFile(to, bytes); }
    }
    const executable = path.join(target, entrypoint(os));
    if (!(await fs.stat(executable)).isFile()) throw new Error("Terraria archive has no server executable");
    if (os !== "win32") await fs.chmod(executable, 0o755);
}
function safeRelative(name: string): string {
    if (name.split("/").some(p => p === ".." || p === ".") || name.includes("\\") || path.isAbsolute(name)) throw new Error(`Unsafe archive entry: ${name}`);
    return name;
}
/** tModLoader's release ZIP is the whole server; it is unpacked in batches so its ~170 MB never sits in memory at once. */
export async function unpackTmodloader(archive: Uint8Array, target: string, version: string): Promise<void> {
    const release = tmodloaderReleaseFor(version);
    if (archive.length !== release.size || createHash("sha256").update(archive).digest("hex") !== release.sha256) throw new Error("tModLoader archive size/SHA-256 mismatch; nothing was installed");
    const { unzipSync } = await loadZip();
    const names: string[] = [];
    unzipSync(archive, { filter: file => { names.push(safeRelative(file.name)); return false; } });
    for (let i = 0; i < names.length; i += 64) {
        const batch = new Set(names.slice(i, i + 64));
        const entries = unzipSync(archive, { filter: file => batch.has(file.name) });
        for (const name of batch) {
            const to = path.join(target, name);
            if (name.endsWith("/")) { await fs.mkdir(to, { recursive: true }); continue; }
            const bytes = entries[name];
            if (!bytes) throw new Error(`tModLoader archive entry could not be read: ${name}`);
            await fs.mkdir(path.dirname(to), { recursive: true });
            await fs.writeFile(to, bytes);
        }
    }
    if (!(await fs.stat(path.join(target, TMODLOADER_ENTRYPOINT))).isFile()) throw new Error("tModLoader archive has no tModLoader.dll");
}
/** Downloads a release of the software, checks it and swaps it in for the one installed; worlds and options are outside it. A `signal` that aborts stops the download, and the old install stays. */
export async function install(ctx: Server, software: TerrariaSoftware, version: string, signal?: AbortSignal): Promise<void> {
    const release = archiveFor(software, version);
    const url = `${await endpoint(release.endpoint)}${release.path}`;
    await installDownload(ctx, {
        id: "terraria", name: "Terraria", url, sha256: release.sha256, extension: ".zip",
        target: path.join(await ctx.root(), "install", release.directory),
        unpack: async (archive, staging) => {
            const bytes = await fs.readFile(archive);
            if (software === "tmodloader") await unpackTmodloader(bytes, staging, version);
            else await unpackArchive(bytes, staging, version, process.platform);
        },
        record: { file: "manifest.json", data: { software, version, source: url, sha256: release.sha256, os: process.platform, arch: process.arch } },
    }, signal);
}
