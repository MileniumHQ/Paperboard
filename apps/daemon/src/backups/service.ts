// The daemon's backup service: making, listing, restoring and deleting a
// panel's backups at the location the user chose for it.
//
// A backup goes as far as the panel's service takes it, holding the
// panel's operation lock (installs and uninstalls wait):
// 1. beforeBackup stops what would write over the copy and names the files
// 2. the files that changed since the last backup are packed as they are;
//    nothing is stopped by the daemon
// 3. afterBackup lets the panel carry on
// 4. the archive is uploaded, after the lock is released
//
// A restore downloads the archives the backup needs, checks every file
// against its list and the panel version that made it, then, holding the lock:
// beforeRestore stops what uses the files, they are swapped for the
// backup's (restore.ts), and afterRestore hands the panel its data back.
// When afterRestore fails, the files go back and it hears the failure.
import * as fs from "fs";
import * as path from "path";
import type { PaperCraneEngine } from "../engine/index";
import { invalidParams } from "../rpc/errors";
import { logger } from "../core/logger";
import { computerHostname } from "../server/hostname";
import { pack, scan, type ArchiveContents } from "./archive";
import { destination, freeName, putOver } from "./copyOut";
import { folderEntries, type BackupContentsList } from "./list";
import type { StoredAnswer } from "./peerStore";
import { copyChanged, isBackupFileName, listAllBackups, listBackups, placeStaged, previousList, putBackup, readBackupList, readOldContents, removeBackup, removeStrays, stageBackup, type Copied, type Shelf } from "./catalog";
import { writeList } from "./list";
import { BackupLocations, conflict, notFound, type CloudEndpoints } from "./locations";
import { recoverRestores, swapIn, type UnrecoveredRestore } from "./restore";
import { SerialQueue } from "@mileniumhq/paperapi/serialQueue";
import { BACKUP_ID_RE, MAX_BACKUP_PATHS, backupPathsProblem, newBackupId, type BackupProgress, type BackupProgressChange, type BackupRecord, type BackupStep } from "./types";
import { isBackupPath } from "@mileniumhq/paperapi/backups";
import { BACKUP_LABEL_MAX, LOCAL_LOCATION_ID } from "@mileniumhq/paperapi/protocol";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { clipProblemReport } from "@mileniumhq/paperapi/problemShape";
import { problemsFor } from "../rpc/problems";
import type { Peers } from "../peers/peers";
import { devices, type DeviceWatch } from "../system/devices";
import type { BackupFolder, BackupLocation, BackupsAtLocation } from "@mileniumhq/paperapi/backups";
import { t } from "../lang";

/** byte counts reach listeners at most this often; a new step at once */
export const PROGRESS_INTERVAL_MS = 250;

function versionParts(v: string): [number, number, number] | null {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** true when a backup from version `made` should not go onto `installed` */
export function isNewerVersion(made: string | null, installed: string | null): boolean {
    if (made === null || installed === null || made === installed) return false;
    const a = versionParts(made);
    const b = versionParts(installed);
    // versions that cannot be compared are not assumed safe
    if (!a || !b) return true;
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
}

/** what beforeBackup answered, checked: the panel names its own files, but only its own */
export function backupContents(answer: unknown): ArchiveContents & { root: string | null } {
    const refuse = (why: string) => new Error(`The panel's beforeBackup answered something that is not a backup's contents: ${why}`);
    if (!answer || typeof answer !== "object") throw refuse("it is not an object");
    const { paths, exclude = [], skip = [], data = null, name = null, root = null } = answer as Record<string, unknown>;
    const problem = backupPathsProblem(paths, exclude);
    if (problem) throw refuse(problem);
    const named = paths as string[];
    const left = exclude as string[];
    if (!Array.isArray(skip) || skip.length > MAX_BACKUP_PATHS || skip.some((n) => typeof n !== "string" || !isBackupPath(n) || n === "" || n.includes("/"))) {
        throw refuse("skip must list file names");
    }
    if (name !== null && (typeof name !== "string" || name.length > BACKUP_LABEL_MAX)) throw refuse(`name must be at most ${BACKUP_LABEL_MAX} characters`);
    if (root !== null && (typeof root !== "string" || !path.isAbsolute(root) || root.length > 4096)) throw refuse("root must be a folder's whole path");
    if (named.length === 0 && data === null) throw refuse("it names no files and hands over no data");
    return { paths: named, exclude: left, skip: skip as string[], data, name, root: root === null ? null : path.normalize(root) };
}

/** what a location's device is held for while a backup runs: said when someone tries to eject it */
const doing = (kind: BackupProgress["kind"]): string =>
    ({ create: t("backups.doing.create"), restore: t("backups.doing.restore"), copy: t("backups.doing.copy") })[kind];

/** why another backup can't start while one runs for the panel, or the target */
const busy = (kind: BackupProgress["kind"], forPanel: boolean): string =>
    forPanel
        ? { create: t("backups.busy.createPanel"), restore: t("backups.busy.restorePanel"), copy: t("backups.busy.copyPanel") }[kind]
        : { create: t("backups.busy.createTarget"), restore: t("backups.busy.restoreTarget"), copy: t("backups.busy.copyTarget") }[kind];

/** why a backup can't be deleted while one runs for the panel, or the target */
const busyDeleting = (kind: BackupProgress["kind"], forPanel: boolean): string =>
    forPanel
        ? { create: t("backups.busyDeleting.createPanel"), restore: t("backups.busyDeleting.restorePanel"), copy: t("backups.busyDeleting.copyPanel") }[kind]
        : { create: t("backups.busyDeleting.createTarget"), restore: t("backups.busyDeleting.restoreTarget"), copy: t("backups.busyDeleting.copyTarget") }[kind];

type Report = (step: BackupStep, done?: number | null, total?: number | null) => void;

/** a backup of a panel, at its target's location unless one is named */
export interface WhichBackup {
    panelId: string;
    target: string | null;
    backupId: string;
    locationId: string | null;
}

export interface CopyOut {
    into: string;
    /** null for all of it */
    paths: string[] | null;
    as: "files" | "archive";
    exists: "replace" | "keep-both";
    /** what an archive is called, without its ending */
    name: string | null;
}

const LISTS_KEPT = 4;

export class BackupService {
    readonly locations: BackupLocations;
    private readonly workDir: string;
    /** the running backups and restores, by panel and target */
    private readonly running = new Map<string, BackupProgress & { sentAt: number }>();
    private readonly progressListeners = new Set<(change: BackupProgressChange) => void>();
    /** one panel's copies and swaps run one after another, whatever their target */
    private readonly panelTurns = new Map<string, SerialQueue>();
    private readonly changeListeners = new Set<(panelId: string | null, target: string | null) => void>();
    private readonly removals = new SerialQueue();
    /** this computer's id and name, as every paired computer knows it */
    private identify = (): { id: string; name: string } => ({ id: LOCAL_LOCATION_ID, name: computerHostname() });

    constructor(
        private readonly engine: PaperCraneEngine,
        endpoints: Partial<CloudEndpoints> = {},
        watch: DeviceWatch = devices,
    ) {
        const root = path.join(engine.getAppDataDir(), "backups");
        // beside the data, so restored files move in with a rename
        this.workDir = path.join(root, ".work");
        this.locations = new BackupLocations(engine, root, this.workDir, endpoints, watch);
    }

    /** the daemon's peers, which a service on its own (a test's) has none of */
    usePeers(peers: Peers): void {
        this.identify = () => {
            const own = peers.computers().find((computer) => computer.isThis)!;
            return { id: own.id, name: own.name };
        };
        this.locations.usePeers(peers);
        this.locations.onChanged((panelId) => this.changed(panelId, null));
    }

    /** startup only, before panel services start: rolls back each restore a crash
     * interrupted, and gives the ones that could not be */
    recoverAtStartup(): UnrecoveredRestore[] {
        return recoverRestores(this.workDir, (panelId) => this.engine.resolveAppFilesDir(panelId));
    }

    /** runs fn when the panel's earlier copies and swaps are done, holding its operation lock */
    private turn<T>(panelId: string, fn: () => Promise<T>): Promise<T> {
        let queue = this.panelTurns.get(panelId);
        if (!queue) this.panelTurns.set(panelId, (queue = new SerialQueue()));
        return queue.run(() => this.engine.withPanelOperation(panelId, fn));
    }

    // ─── Progress ───────────────────────────────────────────────────────

    /** where the panel's backups go, and the target's running backup */
    status(panelId: string, target: string | null): { location: BackupLocation | null; progress: BackupProgress | null } {
        const running = this.running.get(key(panelId, target));
        return { location: this.locations.forPanel(panelId, target), progress: running ? withoutStamp(running) : null };
    }

    /** the backups and restores running now for a panel, any target */
    progressFor(panelId: string): BackupProgress[] {
        return [...this.running.values()].filter((p) => p.panelId === panelId).map(withoutStamp);
    }

    /** hears that what there is of a panel's backups, or where they go, changed; null for any panel's */
    onChanged(listener: (panelId: string | null, target: string | null) => void): () => void {
        this.changeListeners.add(listener);
        return () => this.changeListeners.delete(listener);
    }

    private readonly changed = (panelId: string | null, target: string | null): void => {
        for (const listener of [...this.changeListeners]) listener(panelId, target);
    };

    /** hears every running backup's step and bytes, and its end */
    onProgress(listener: (change: BackupProgressChange) => void): () => void {
        this.progressListeners.add(listener);
        return () => this.progressListeners.delete(listener);
    }

    private emit(change: BackupProgressChange): void {
        for (const listener of this.progressListeners) {
            try {
                listener(change);
            } catch (err) {
                // quiet: a listener is a socket's delivery, which reports its own failures
                logger.error("[backups] a progress listener failed:", err);
            }
        }
    }

    /** runs one backup or restore of a target, reporting its steps; one at a time per target */
    private async job<T>(panelId: string, target: string | null, kind: BackupProgress["kind"], first: BackupStep, shelf: Shelf, run: (report: Report) => Promise<T>): Promise<T> {
        const id = key(panelId, target);
        const current = this.running.get(id);
        if (current) throw conflict(busy(current.kind, target === null));
        const report: Report = (step, done = null, total = null) => {
            const previous = this.running.get(id);
            const now = Date.now();
            const progress: BackupProgress = { panelId, target, kind, step, done, total };
            // byte counts at most every PROGRESS_INTERVAL_MS; a new step or a finished one at once
            const due = !previous || previous.step !== step || done === total || now - previous.sentAt >= PROGRESS_INTERVAL_MS;
            this.running.set(id, { ...progress, sentAt: due ? now : previous!.sentAt });
            if (due) this.emit({ panelId, target, progress });
        };
        report(first);
        // a drive isn't ejected from under it
        const release = shelf.store.hold?.(doing(kind));
        try {
            fs.mkdirSync(this.workDir, { recursive: true });
            return await run(report);
        } finally {
            release?.();
            this.running.delete(id);
            this.emit({ panelId, target, progress: null });
        }
    }

    // ─── A panel's backups ──────────────────────────────────────────────

    /**
     * Backs a panel's target up. A `signal` that aborts stops it wherever it
     * is: the panel hears the copy failed (its afterBackup lets the target
     * carry on as it was), and nothing of it stays at the location.
     */
    async create(panelId: string, target: string | null, label: string | null, signal?: AbortSignal): Promise<BackupRecord> {
        if (label !== null && (typeof label !== "string" || label.length > BACKUP_LABEL_MAX)) {
            throw invalidParams(`label must be at most ${BACKUP_LABEL_MAX} characters`);
        }
        const hooks = this.engine.backupHooks(panelId);
        if (!hooks?.has("before-backup")) throw conflict(hooks ? t("backups.noBeforeBackup") : t("backups.notRunningBackup"));
        const shelf = await this.locations.shelfFor(panelId, target);
        const computer = this.identify();
        return this.job(panelId, target, "create", "preparing", shelf, async (report) => {
            const id = newBackupId();
            const archive = path.join(this.workDir, `${id}.pbbackup`);
            const listFile = path.join(this.workDir, `${id}.pblist`);
            try {
                await removeStrays(shelf, panelId, target);
                // read before the panel waits: the location may be slow
                const previous = await previousList(shelf, panelId, target, computer.id);
                const made = await this.turn(panelId, async () => {
                    // stopped while it waited its turn: the panel is never asked
                    signal?.throwIfAborted();
                    const panelVersion = this.engine.installedPanelVersion(panelId);
                    const answer = await this.engine.askBackupHook(panelId, "before-backup", { target });
                    // from here the panel is ready for a copy: it hears how the copy went, whatever happens
                    let contents: ReturnType<typeof backupContents> | null = null;
                    let copied: Copied | null = null;
                    let failure: unknown = null;
                    try {
                        signal?.throwIfAborted();
                        contents = backupContents(answer);
                        report("packing");
                        copied = await copyChanged(this.folderOf(panelId, contents.root), id, contents, previous, archive, (done, total) => report("packing", done, total), undefined, signal);
                    } catch (err) {
                        failure = err;
                    }
                    report("resuming");
                    if (this.engine.backupHooks(panelId)?.has("after-backup")) {
                        const ended = failure === null ? { target, ok: true } : { target, ok: false, error: errorMessage(failure) };
                        try {
                            await this.engine.askBackupHook(panelId, "after-backup", { copied: ended });
                        } catch (err) {
                            throw new Error(failure === null ? t("backups.copiedButStuck", { reason: errorMessage(err) }) : t("backups.copyFailedAndStuck", { failure: errorMessage(failure), reason: errorMessage(err) }), { cause: err });
                        }
                    }
                    if (failure !== null) throw failure;
                    return { copied: copied!, panelVersion, contents: contents! };
                });
                const { copied, contents } = made;
                const list = await writeList(copied.list, listFile);
                const record: BackupRecord = {
                    format: 3,
                    id,
                    panelId,
                    target,
                    createdAt: new Date().toISOString(),
                    size: copied.bytes,
                    sha256: list.sha256,
                    panelVersion: made.panelVersion,
                    label: label?.trim() || null,
                    root: contents.root,
                    paths: contents.paths,
                    exclude: contents.exclude,
                    added: copied.added,
                    needs: copied.list.archives.map((kept) => kept.id).filter((kept) => kept !== id),
                    computer,
                    name: contents.name,
                };
                const total = list.size + copied.parts.reduce((sum, part) => sum + part.size, 0);
                report("saving", 0, total);
                await putBackup(shelf, record, copied, listFile, (done) => report("saving", Math.min(done, total), total), signal);
                this.changed(panelId, target);
                return record;
            } finally {
                await fs.promises.rm(archive, { force: true });
                await fs.promises.rm(listFile, { force: true });
            }
        });
    }

    /** the folder a backup's paths are in */
    private folderOf(panelId: string, root: string | null): string {
        if (root === null) return this.engine.resolveAppFilesDir(panelId);
        if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(t("backups.noFolder", { folder: root }));
        const own = path.relative(fs.realpathSync(root), fs.realpathSync(path.dirname(this.workDir)));
        if (own === "" || (!own.startsWith("..") && !path.isAbsolute(own))) throw new Error(t("backups.ownFolder", { folder: root }));
        return root;
    }

    /** this computer's backups of the target at its location; other computers' may share it */
    async list(panelId: string, target: string | null): Promise<BackupRecord[]> {
        const own = this.identify().id;
        const records = await listBackups(await this.locations.shelfFor(panelId, target), panelId, target);
        return records.filter((record) => record.computer === null || record.computer.id === own);
    }

    /**
     * every backup at every location this computer backs up to, one panel's or
     * all of them; a location that can't be read says why. Another computer's
     * storage device is left out: only that computer reads it.
     */
    async everywhere(panelId: string | null): Promise<BackupsAtLocation[]> {
        return Promise.all(
            this.locations.list().filter((location) => location.usable).map(async (location): Promise<BackupsAtLocation> => {
                try {
                    return { location, backups: await listAllBackups(await this.locations.shelfAt(location.id), panelId), error: null };
                } catch (err) {
                    // quiet: the answer says why, beside the locations that could be read
                    return { location, backups: [], error: errorMessage(err) };
                }
            }),
        );
    }

    private shelf(panelId: string, target: string | null, locationId: string | null): Promise<Shelf> {
        return locationId === null ? this.locations.shelfFor(panelId, target) : this.locations.shelfAt(locationId);
    }

    private async find(shelf: Shelf, panelId: string, target: string | null, backupId: string): Promise<BackupRecord> {
        if (typeof backupId !== "string" || !BACKUP_ID_RE.test(backupId)) throw invalidParams("backupId is not a backup id");
        const record = (await listBackups(shelf, panelId, target)).find((r) => r.id === backupId);
        if (!record) throw notFound(t("backups.notAtLocation", { backup: backupId }));
        return record;
    }

    /** one folder of what a backup holds ("" is the top), and the JSON the panel handed over */
    async contents(which: WhichBackup, folder: string): Promise<BackupFolder> {
        const shelf = await this.shelf(which.panelId, which.target, which.locationId);
        const record = await this.find(shelf, which.panelId, which.target, which.backupId);
        const list = await this.listOf(shelf, record);
        return { record, entries: folderEntries(list, folder), data: list.data };
    }

    /** the lists looked into last: a folder after another reads its list once */
    private readonly lists = new Map<string, BackupContentsList>();

    private async listOf(shelf: Shelf, record: BackupRecord): Promise<BackupContentsList> {
        const at = `${record.panelId}/${record.target ?? ""}/${record.id}`;
        let list = this.lists.get(at);
        if (!list) {
            fs.mkdirSync(this.workDir, { recursive: true });
            list = record.format === 3 ? await readBackupList(shelf, record) : await this.withStaging((staging) => readOldContents(shelf, record, staging));
        }
        this.lists.delete(at);
        this.lists.set(at, list);
        for (const oldest of [...this.lists.keys()].slice(0, -LISTS_KEPT)) this.lists.delete(oldest);
        return list;
    }

    private async withStaging<T>(use: (staging: string) => Promise<T>): Promise<T> {
        fs.mkdirSync(this.workDir, { recursive: true });
        const staging = await fs.promises.mkdtemp(path.join(this.workDir, "unpack-"));
        try {
            return await use(staging);
        } finally {
            await fs.promises.rm(staging, { recursive: true, force: true });
        }
    }

    /**
     * Copies a backup's files into a folder of this computer: all of them, or
     * those at `paths`, each under its own name there. As an archive they are
     * one .tar.gz. Resolves with what was made there.
     */
    async copyOut(which: WhichBackup, options: CopyOut): Promise<{ made: string[] }> {
        const into = destination(options.into);
        if (options.paths?.some((chosen) => !isBackupPath(chosen))) throw invalidParams("paths must name files in the backup");
        if (options.name !== null && /[/\\:*?"<>|\u0000-\u001f]|^\.+$/.test(options.name)) throw invalidParams("name can't be a file's name");
        const shelf = await this.shelf(which.panelId, which.target, which.locationId);
        return this.job(which.panelId, which.target, "copy", "downloading", shelf, async (report) => {
            const record = await this.find(shelf, which.panelId, which.target, which.backupId);
            return this.withStaging(async (staging) => {
                const { filesDir, data } = await stageBackup(shelf, record, staging, report, options.paths);
                const chosen = options.paths?.filter((chosenPath) => chosenPath !== "") ?? [];
                for (const relative of chosen) if (!fs.existsSync(path.join(filesDir, ...relative.split("/")))) throw notFound(t("backups.holdsNo", { path: relative }));
                if (options.as === "archive") {
                    report("packing");
                    const archive = path.join(staging, "whole");
                    const { files } = await scan(filesDir, { paths: chosen.length ? chosen : [""], exclude: [], skip: [], data: null, name: null });
                    await pack(files.map((file) => ({ path: file.path, file: path.join(filesDir, file.path) })), archive, undefined, { member: "data.json", body: Buffer.from(JSON.stringify(data)) });
                    report("saving");
                    const name = freeName(into, `${options.name ?? record.id}.tar.gz`, ".tar.gz");
                    await putOver(archive, path.join(into, name));
                    return { made: [name] };
                }
                report("restoring");
                const from = chosen.length ? chosen : await fs.promises.readdir(filesDir);
                const made: string[] = [];
                for (const relative of from) {
                    const staged = path.join(filesDir, ...relative.split("/"));
                    const base = path.basename(staged);
                    const name = options.exists === "replace" ? base : freeName(into, base, fs.statSync(staged).isDirectory() ? "" : path.extname(base));
                    await putOver(staged, path.join(into, name));
                    made.push(name);
                }
                return { made };
            });
        });
    }

    /**
     * Puts a backup's files in place and hands the panel its data back. `from`
     * is where it is when that isn't the target's own history: another
     * computer's backup, or one of another target. Its files then go where the
     * panel's beforeRestore says.
     */
    async restore(panelId: string, target: string | null, backupId: string, from: { target: string | null; locationId: string } | null = null): Promise<BackupRecord> {
        const hooks = this.engine.backupHooks(panelId);
        if (!hooks?.has("after-restore")) throw conflict(hooks ? t("backups.noAfterRestore") : t("backups.notRunningRestore"));
        const shelf = await this.shelf(panelId, target, from?.locationId ?? null);
        return this.job(panelId, target, "restore", "downloading", shelf, async (report) => {
            const record = await this.find(shelf, panelId, from ? from.target : target, backupId);
            if (record.root !== null) throw conflict(t("backups.folderBackup"));
            const installed = this.engine.installedPanelVersion(panelId);
            if (isNewerVersion(record.panelVersion, installed)) {
                throw conflict(t("backups.newerPanel", { made: String(record.panelVersion), installed: String(installed) }));
            }
            return this.withStaging(async (staging) => {
                const { filesDir, data } = await stageBackup(shelf, record, staging, report);
                await this.turn(panelId, async () => {
                    report("preparing");
                    const place = this.engine.backupHooks(panelId)?.has("before-restore")
                        ? await this.engine.askBackupHook(panelId, "before-restore", { restore: { target, backup: record } })
                        : null;
                    report("restoring");
                    // the panel stopped for the restore: whatever happens, it hears how it ended
                    const failed = async (err: unknown): Promise<never> => {
                        try {
                            await this.engine.askBackupHook(panelId, "after-restore", { ended: { target, backup: record, ok: false, error: errorMessage(err) } });
                        } catch (tellErr) {
                            throw new Error(t("backups.restoreFailedAndStuck", { failure: errorMessage(err), reason: errorMessage(tellErr) }), { cause: err });
                        }
                        throw err;
                    };
                    let swap: ReturnType<typeof swapIn>;
                    try {
                        const placed = placeStaged(filesDir, path.join(staging, "placed"), record, place);
                        swap = swapIn(this.workDir, panelId, this.engine.resolveAppFilesDir(panelId), placed.filesDir, placed);
                    } catch (err) {
                        return failed(err);
                    }
                    report("resuming");
                    try {
                        await this.engine.askBackupHook(panelId, "after-restore", { ended: { target, backup: record, ok: true, data } });
                    } catch (err) {
                        const why = new Error(t("backups.putBack", { reason: errorMessage(err) }), { cause: err });
                        try {
                            swap.rollback();
                        } catch (rollbackErr) {
                            throw new Error(t("backups.joined", { first: why.message, second: errorMessage(rollbackErr) }), { cause: err });
                        }
                        return failed(why);
                    }
                    // the panel carries on over the restored files: they are never touched again
                    try {
                        swap.commit();
                    } catch (err) {
                        // quiet: the restore went through; what is left is shown as a standing problem
                        logger.error(`[backups] ${panelId}'s restore went through, but couldn't be marked finished:`, err);
                        problemsFor(this.engine).report(panelId, {
                            key: "paperboard:unfinished-restore",
                            title: t("restore.unfinishedTitle"),
                            message: clipProblemReport({ title: "", message: t("restore.unfinishedMessage", { reason: errorMessage(err) }) }).message,
                        });
                        return;
                    }
                    await swap.clear();
                });
                return record;
            });
        });
    }

    remove({ panelId, target, backupId, locationId }: WhichBackup): Promise<void> {
        const idle = () => {
            const running = this.running.get(key(panelId, target));
            if (running) throw conflict(busyDeleting(running.kind, target === null));
        };
        idle();
        // one after another: each has to see what the last one left
        return this.removals.run(async () => {
            idle();
            const shelf = await this.shelf(panelId, target, locationId);
            const release = shelf.store.hold?.(t("backups.doing.delete"));
            try {
                await removeBackup(shelf, await this.find(shelf, panelId, target, backupId));
            } finally {
                release?.();
            }
            this.changed(panelId, target);
        });
    }

    // ─── This computer's own folder, for other computers' backups ───────

    async stored(prefix: string): Promise<StoredAnswer> {
        if (!/^[A-Za-z0-9_./-]*$/.test(prefix) || prefix.includes("..")) throw invalidParams("prefix is not a folder of backups");
        const store = this.locations.own();
        const [files, available] = await Promise.all([store.list(prefix), store.available()]);
        return { files, available };
    }

    /** readies the folder another computer is about to put a file in */
    storedFolder(name: string): void {
        this.locations.own().ready(backupFileName(name));
    }

    storedRemove(name: string): Promise<void> {
        return this.locations.own().remove(backupFileName(name));
    }
}

function backupFileName(name: string): string {
    if (!isBackupFileName(name)) throw invalidParams("name is not a backup's file");
    return name;
}

const key = (panelId: string, target: string | null) => `${panelId}\n${target ?? ""}`;

const withoutStamp = ({ sentAt: _sentAt, ...progress }: BackupProgress & { sentAt: number }): BackupProgress => progress;
