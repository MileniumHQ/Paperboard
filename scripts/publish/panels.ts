// The panels as packages: what Papercrane installs them
// from (apps/daemon/src/library.rs). A release makes them for every target,
// and scripts/dev/registry.ts serves the ones that were just built.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { execFileSync } from "child_process";
import { join } from "path";
import * as tar from "tar";
import type { PackageRecord, PlatformDownload, PlatformKey } from "../../services/origami/scripts/lib/records";

const PANELS_DIR = join(import.meta.dir, "..", "..", "panels");

export interface Panel {
    /** the folder with its manifest and icon */
    dir: string;
    manifest: { id: string; name: string; description: string; version: string; icon: string; program: string; store: Record<string, unknown> };
}

/** Those that are programs of their own, without the parts of Paperboard that are beside them. */
export function allPanels(): Panel[] {
    return readdirSync(PANELS_DIR)
        .map((name) => join(PANELS_DIR, name))
        .filter((dir) => existsSync(join(dir, "manifest.json")))
        .map((dir) => ({ dir, manifest: JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) }));
}

/** Packs one with its program from `programs`, by way of a folder in `work` that's gone afterwards. */
export function packPanel({ dir, manifest }: Panel, programs: string, windows: boolean, work: string, file: string): void {
    const program = manifest.program + (windows ? ".exe" : "");
    const folder = join(work, manifest.id);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    copyFileSync(join(programs, program), join(folder, program));
    chmodSync(join(folder, program), 0o755);
    // What macOS only lets a program do that's signed for it
    const entitlements = join(dir, "entitlements.plist");
    if (process.platform === "darwin" && existsSync(entitlements)) execFileSync("codesign", ["--force", "--sign", "-", "--entitlements", entitlements, join(folder, program)]);
    copyFileSync(join(dir, manifest.icon), join(folder, manifest.icon));
    // Its page in the library stays there
    const { store: _, ...own } = manifest;
    writeFileSync(join(folder, "manifest.json"), JSON.stringify(own, null, 4));
    tar.create({ gzip: true, file, cwd: folder, sync: true, portable: true }, ["manifest.json", manifest.icon, program]);
    rmSync(folder, { recursive: true });
}

/** Its record at the registry, which `signRecord` signs. */
export function panelRecord(id: string, version: string, files: Partial<Record<PlatformKey, PlatformDownload>>): PackageRecord {
    const platforms = Object.fromEntries(Object.entries(files).map(([target, file]) => [target, { ...file, layout: "root" as const }]));
    return { name: id, version, platforms };
}
