// The panels of native/panels as packages: what Papercrane installs them
// from (native/daemon/src/library.rs). A release makes them for every target,
// and native/tools/registry.ts serves the ones that were just built.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import * as tar from "tar";
import type { PackageRecord, PlatformDownload, PlatformKey } from "../../services/origami/scripts/lib/records";

export const NATIVE_DIR = join(import.meta.dir, "..", "..", "native");
const PANELS_DIR = join(NATIVE_DIR, "panels");

export interface NativePanel {
    /** the folder with its manifest and icon */
    dir: string;
    manifest: { id: string; name: string; description: string; version: string; icon: string; program: string };
}

/** Those that are programs of their own, without the parts of Paperboard that are beside them. */
export function nativePanels(): NativePanel[] {
    return readdirSync(PANELS_DIR)
        .map((name) => join(PANELS_DIR, name))
        .filter((dir) => existsSync(join(dir, "manifest.json")))
        .map((dir) => ({ dir, manifest: JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) }));
}

/** Packs one with its program from `programs`, by way of a folder in `work` that's gone afterwards. */
export function packPanel({ dir, manifest }: NativePanel, programs: string, windows: boolean, work: string, file: string): void {
    const program = manifest.program + (windows ? ".exe" : "");
    const folder = join(work, manifest.id);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    copyFileSync(join(programs, program), join(folder, program));
    chmodSync(join(folder, program), 0o755);
    copyFileSync(join(dir, manifest.icon), join(folder, manifest.icon));
    writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest, null, 4));
    tar.create({ gzip: true, file, cwd: folder, sync: true, portable: true }, ["manifest.json", manifest.icon, program]);
    rmSync(folder, { recursive: true });
}

/** Its record at the registry, which `signRecord` signs. */
export function panelRecord(id: string, version: string, files: Partial<Record<PlatformKey, PlatformDownload>>): PackageRecord {
    const platforms = Object.fromEntries(Object.entries(files).map(([target, file]) => [target, { ...file, layout: "root" as const }]));
    return { name: id, version, platforms };
}
