// What a shots.ts prepare() writes into a stage's data folder, in the forms
// Paperboard keeps on disk. These are the forms a person's own data is in,
// so they hold still: a stage that starts from them starts as that person's
// Paperboard would.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { REPO_DIR } from "./repo";

/** a panel's config document, configs/<panelId>.json (config.get(panelId)) */
export function writeConfig(dataDir: string, panelId: string, value: unknown): void {
    fs.mkdirSync(path.join(dataDir, "configs"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "configs", `${panelId}.json`), JSON.stringify(value));
}

/** a file in the panel's own folder, files/<panelId>/<name> (files.read, and config.get with a path); a value that isn't text is written as JSON */
export function writePanelFile(dataDir: string, panelId: string, name: string, content: unknown): void {
    const file = path.join(dataDir, "files", panelId, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

/**
 * What a panel shares with every computer (its contract's `shared` fields,
 * sharedBy), as sync/<panelId>.json holds it: each field's values by name,
 * all written by this computer.
 */
export function writeShared(dataDir: string, panelId: string, fields: Record<string, Record<string, unknown>>): void {
    const self = "5407ca5e5407ca5e";
    let count = 0;
    const lines = Object.entries(fields).flatMap(([field, values]) => Object.entries(values).map(([name, value]) => ({ key: `${field}/${name}`, value, by: self, count: ++count })));
    fs.mkdirSync(path.join(dataDir, "sync"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "sync", `${panelId}.json`), JSON.stringify({ self, lines, seen: { [self]: count } }));
}

/** a widget on Home, on this computer */
export interface HomeWidget {
    /** its own id: two copies of one widget are two */
    id: string;
    /** a built-in widget ("clock", "disk", …), or the panel's own id for one a panel serves */
    widgetId: string;
    /** the panel that serves it; left out for a built-in one */
    panelId?: string;
    /** cells across and down, "2x1" */
    size: string;
    /** cells from Home's left edge and top */
    x: number;
    y: number;
    /** what was chosen for its options, by option id */
    options?: Record<string, string>;
}

/**
 * Home's window layout, as every computer shares it (local/shared.json).
 * Home names this computer "local" until it saves the layout again under
 * the id every computer knows it by.
 */
export function writeHome(dataDir: string, widgets: HomeWidget[]): void {
    for (const widget of widgets) {
        if (!/^[A-Za-z0-9-]{1,64}$/.test(widget.id)) throw new Error(`Home widget id "${widget.id}" can hold only letters, digits and dashes`);
    }
    const items = widgets.map(({ panelId, ...widget }) => ({ ...widget, computerId: "local", ...(panelId ? { source: "panel", panelId } : { source: "builtin" }) }));
    fs.mkdirSync(path.join(dataDir, "local"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "local", "shared.json"), JSON.stringify({ lines: [{ key: "home/window", value: { version: 2, items }, by: "shotkit", count: 1, life: 1 }] }));
}

/**
 * The stage's computer's name, the same on every machine that takes the
 * pictures: the daemon is renamed to it, and what a scene writes for this
 * computer (a backup, a shell prompt) says it too.
 */
export const STAGE_COMPUTER = "pxlblade";

/**
 * This computer's id on the stage, for records that name it, such as backups
 * (the daemon lists only its own). The daemon takes it from the TLS identity
 * it makes in local/ on its first start, so this makes that identity first,
 * with the daemon's own code.
 */
export async function stageComputerId(dataDir: string): Promise<string> {
    const daemon = path.join(REPO_DIR, "apps/daemon/src");
    const { loadOrCreateTlsIdentity } = await import(path.join(daemon, "security/tlsIdentity.ts"));
    const { computerId, printOf } = await import(path.join(daemon, "peers/computerLine.ts"));
    return computerId(printOf(loadOrCreateTlsIdentity(path.join(dataDir, "local")).cert));
}

/** a folder as it was at a moment, for writeBackups() */
export interface Backed {
    /** when it was backed up, as epoch ms */
    at: number;
    /** what it was made as: "Scheduled" for one a schedule made, null for one made by hand */
    label: string | null;
    /** writes the folder as it was then into `dir` */
    write(dir: string): void;
}

/**
 * Backups of a folder of a panel's, at this computer's own location, made
 * with the daemon's own code from the folder as it was at each moment: each
 * one leans on the one before, as a scheduled backup does, and holds the
 * files themselves, so they can be looked through and brought back.
 */
export async function writeBackups(dataDir: string, of: { panelId: string; target: string; root: string; name: string; versions: Backed[] }): Promise<void> {
    const daemon = path.join(REPO_DIR, "apps/daemon/src/backups");
    const { copyChanged, previousList, putBackup } = await import(path.join(daemon, "catalog.ts"));
    const { writeList } = await import(path.join(daemon, "list.ts"));
    const { LocalBackupStore } = await import(path.join(daemon, "localStore.ts"));
    const { newBackupId } = await import(path.join(daemon, "types.ts"));
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_DIR, "panels", of.panelId, "manifest.json"), "utf8")) as { version: string };
    const computer = { id: await stageComputerId(dataDir), name: STAGE_COMPUTER };
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "shotkit-backup-"));
    const shelf = { store: new LocalBackupStore(path.join(dataDir, "backups", "panels")), key: {}, workDir: path.join(work, "work") };
    const contents = { paths: [""], exclude: [], skip: [], data: null, name: of.name };
    try {
        for (const [i, version] of [...of.versions].sort((a, b) => a.at - b.at).entries()) {
            const dir = path.join(work, String(i));
            fs.mkdirSync(dir);
            version.write(dir);
            const id = newBackupId(new Date(version.at));
            const previous = await previousList(shelf, of.panelId, of.target, computer.id);
            const copied = await copyChanged(dir, id, contents, previous, path.join(work, `${id}.pbbackup`));
            const listFile = path.join(work, `${id}.pblist`);
            const list = await writeList(copied.list, listFile);
            const record = {
                format: 3, id, panelId: of.panelId, target: of.target, createdAt: new Date(version.at).toISOString(), size: copied.bytes, sha256: list.sha256,
                panelVersion: manifest.version, label: version.label, root: of.root, paths: contents.paths, exclude: contents.exclude, added: copied.added,
                needs: copied.list.archives.map((archive: { id: string }) => archive.id).filter((kept: string) => kept !== id), computer, name: of.name,
            };
            await putBackup(shelf, record, copied, listFile);
        }
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }
}
