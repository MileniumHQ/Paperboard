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
import type { ArchiveContents } from "./archive";
import { copyChanged, listBackups, previousList, putBackup, removeBackup, removeStrays, stageBackup, type Copied, type Shelf } from "./catalog";
import { writeList } from "./list";
import { BackupLocations, conflict, notFound } from "./locations";
import { recoverRestores, swapIn, type UnrecoveredRestore } from "./restore";
import { GOOGLE_ENDPOINTS, type DriveEndpoints } from "./driveStore";
import { SerialQueue } from "@mileniumhq/paperapi/serialQueue";
import { BACKUP_ID_RE, MAX_BACKUP_PATHS, backupPathsProblem, newBackupId, type BackupProgress, type BackupProgressChange, type BackupRecord, type BackupStep } from "./types";
import { isBackupPath } from "@mileniumhq/paperapi/backups";
import { BACKUP_LABEL_MAX, LOCAL_LOCATION_ID } from "@mileniumhq/paperapi/protocol";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { clipProblemReport } from "@mileniumhq/paperapi/problemShape";
import { problemsFor } from "../rpc/problems";
import type { Peers } from "../peers/peers";
import type { BackupLocation } from "@mileniumhq/paperapi/backups";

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
export function backupContents(answer: unknown): ArchiveContents {
    const refuse = (why: string) => new Error(`The panel's beforeBackup answered something that is not a backup's contents: ${why}`);
    if (!answer || typeof answer !== "object") throw refuse("it is not an object");
    const { paths, exclude = [], skip = [], data = null, name = null } = answer as Record<string, unknown>;
    const problem = backupPathsProblem(paths, exclude);
    if (problem) throw refuse(problem);
    const named = paths as string[];
    const left = exclude as string[];
    if (!Array.isArray(skip) || skip.length > MAX_BACKUP_PATHS || skip.some((n) => typeof n !== "string" || !isBackupPath(n) || n === "" || n.includes("/"))) {
        throw refuse("skip must list file names");
    }
    if (name !== null && (typeof name !== "string" || name.length > BACKUP_LABEL_MAX)) throw refuse(`name must be at most ${BACKUP_LABEL_MAX} characters`);
    if (named.length === 0 && data === null) throw refuse("it names no files and hands over no data");
    return { paths: named, exclude: left, skip: skip as string[], data, name };
}

type Report = (step: BackupStep, done?: number | null, total?: number | null) => void;

export class BackupService {
    readonly locations: BackupLocations;
    private readonly workDir: string;
    /** the running backups and restores, by panel and target */
    private readonly running = new Map<string, BackupProgress & { sentAt: number }>();
    private readonly progressListeners = new Set<(change: BackupProgressChange) => void>();
    /** one panel's copies and swaps run one after another, whatever their target */
    private readonly panelTurns = new Map<string, SerialQueue>();
    private readonly removals = new SerialQueue();
    /** this computer's id and name, as every paired computer knows it */
    private identify = (): { id: string; name: string } => ({ id: LOCAL_LOCATION_ID, name: computerHostname() });

    constructor(
        private readonly engine: PaperCraneEngine,
        driveEndpoints: DriveEndpoints = GOOGLE_ENDPOINTS,
    ) {
        const root = path.join(engine.getAppDataDir(), "backups");
        // beside the data, so restored files move in with a rename
        this.workDir = path.join(root, ".work");
        this.locations = new BackupLocations(engine, root, this.workDir, driveEndpoints);
    }

    /** the daemon's peers, which a service on its own (a test's) has none of */
    usePeers(peers: Peers): void {
        this.identify = () => {
            const own = peers.computers().find((computer) => computer.isThis)!;
            return { id: own.id, name: own.name };
        };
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
        return { location: this.locations.forPanel(panelId), progress: running ? withoutStamp(running) : null };
    }

    /** the backups and restores running now for a panel, any target */
    progressFor(panelId: string): BackupProgress[] {
        return [...this.running.values()].filter((p) => p.panelId === panelId).map(withoutStamp);
    }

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
    private async job(panelId: string, target: string | null, kind: "create" | "restore", first: BackupStep, run: (report: Report) => Promise<BackupRecord>): Promise<BackupRecord> {
        const id = key(panelId, target);
        const current = this.running.get(id);
        if (current) throw conflict(`A backup ${current.kind === "create" ? "is being made" : "is being restored"} for this ${target === null ? "panel" : "target"}`);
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
        try {
            fs.mkdirSync(this.workDir, { recursive: true });
            return await run(report);
        } finally {
            this.running.delete(id);
            this.emit({ panelId, target, progress: null });
        }
    }

    // ─── A panel's backups ──────────────────────────────────────────────

    async create(panelId: string, target: string | null, label: string | null): Promise<BackupRecord> {
        if (label !== null && (typeof label !== "string" || label.length > BACKUP_LABEL_MAX)) {
            throw invalidParams(`label must be at most ${BACKUP_LABEL_MAX} characters`);
        }
        const hooks = this.engine.backupHooks(panelId);
        if (!hooks?.has("before-backup")) throw conflict(hooks ? "This panel's service has no beforeBackup, so it can't be backed up" : "The panel's service is not running, so it can't be backed up");
        const shelf = this.locations.shelfFor(panelId);
        const computer = this.identify();
        return this.job(panelId, target, "create", "preparing", async (report) => {
            const id = newBackupId();
            const archive = path.join(this.workDir, `${id}.pbbackup`);
            const listFile = path.join(this.workDir, `${id}.pblist`);
            try {
                await removeStrays(shelf, panelId, target);
                // read before the panel waits: the location may be slow
                const previous = await previousList(shelf, panelId, target, computer.id);
                const made = await this.turn(panelId, async () => {
                    const panelVersion = this.engine.installedPanelVersion(panelId);
                    const answer = await this.engine.askBackupHook(panelId, "before-backup", { target });
                    // from here the panel is ready for a copy: it hears how the copy went, whatever happens
                    let contents: ArchiveContents | null = null;
                    let copied: Copied | null = null;
                    let failure: unknown = null;
                    try {
                        contents = backupContents(answer);
                        report("packing");
                        copied = await copyChanged(this.engine.resolveAppFilesDir(panelId), id, contents, previous, archive, (done, total) => report("packing", done, total));
                    } catch (err) {
                        failure = err;
                    }
                    report("resuming");
                    if (this.engine.backupHooks(panelId)?.has("after-backup")) {
                        const ended = failure === null ? { target, ok: true } : { target, ok: false, error: errorMessage(failure) };
                        try {
                            await this.engine.askBackupHook(panelId, "after-backup", { copied: ended });
                        } catch (err) {
                            throw new Error(`${failure === null ? "The files were copied" : `The copy failed (${errorMessage(failure)})`}, but the panel could not carry on: ${errorMessage(err)}`, { cause: err });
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
                    paths: contents.paths,
                    exclude: contents.exclude,
                    added: copied.added,
                    needs: copied.list.archives.map((kept) => kept.id).filter((kept) => kept !== id),
                    computer,
                    name: contents.name,
                };
                const total = list.size + copied.parts.reduce((sum, part) => sum + part.size, 0);
                report("saving", 0, total);
                await putBackup(shelf, record, copied, listFile, (done) => report("saving", Math.min(done, total), total));
                return record;
            } finally {
                await fs.promises.rm(archive, { force: true });
                await fs.promises.rm(listFile, { force: true });
            }
        });
    }

    list(panelId: string, target: string | null): Promise<BackupRecord[]> {
        return listBackups(this.locations.shelfFor(panelId), panelId, target);
    }

    private async find(shelf: Shelf, panelId: string, target: string | null, backupId: string): Promise<BackupRecord> {
        if (typeof backupId !== "string" || !BACKUP_ID_RE.test(backupId)) throw invalidParams("backupId is not a backup id");
        const record = (await listBackups(shelf, panelId, target)).find((r) => r.id === backupId);
        if (!record) throw notFound(`Backup ${backupId} is not at this panel's backup location`);
        return record;
    }

    async restore(panelId: string, target: string | null, backupId: string): Promise<BackupRecord> {
        const hooks = this.engine.backupHooks(panelId);
        if (!hooks?.has("after-restore")) throw conflict(hooks ? "This panel's service has no afterRestore, so it can't restore its backups" : "The panel's service is not running, so it can't restore its backups");
        const shelf = this.locations.shelfFor(panelId);
        return this.job(panelId, target, "restore", "downloading", async (report) => {
            const record = await this.find(shelf, panelId, target, backupId);
            const installed = this.engine.installedPanelVersion(panelId);
            if (isNewerVersion(record.panelVersion, installed)) {
                throw conflict(`This backup was made by version ${record.panelVersion} of the panel; ${installed} is installed. Update the panel first`);
            }
            const staging = await fs.promises.mkdtemp(path.join(this.workDir, "unpack-"));
            try {
                const { filesDir, data } = await stageBackup(shelf, record, staging, report);
                await this.turn(panelId, async () => {
                    report("preparing");
                    if (this.engine.backupHooks(panelId)?.has("before-restore")) {
                        await this.engine.askBackupHook(panelId, "before-restore", { restore: { target, backup: record } });
                    }
                    report("restoring");
                    // the panel stopped for the restore: whatever happens, it hears how it ended
                    const failed = async (err: unknown): Promise<never> => {
                        try {
                            await this.engine.askBackupHook(panelId, "after-restore", { ended: { target, backup: record, ok: false, error: errorMessage(err) } });
                        } catch (tellErr) {
                            throw new Error(`${errorMessage(err)}; then the panel could not carry on: ${errorMessage(tellErr)}`, { cause: err });
                        }
                        throw err;
                    };
                    let swap: ReturnType<typeof swapIn>;
                    try {
                        swap = swapIn(this.workDir, panelId, this.engine.resolveAppFilesDir(panelId), filesDir, record);
                    } catch (err) {
                        return failed(err);
                    }
                    report("resuming");
                    try {
                        await this.engine.askBackupHook(panelId, "after-restore", { ended: { target, backup: record, ok: true, data } });
                    } catch (err) {
                        const why = new Error(`The panel could not pick up from the restored files, so they were put back: ${errorMessage(err)}`, { cause: err });
                        try {
                            swap.rollback();
                        } catch (rollbackErr) {
                            throw new Error(`${why.message}; ${errorMessage(rollbackErr)}`, { cause: err });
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
                            title: "A restore couldn't be marked finished",
                            message: clipProblemReport({ title: "", message: `The backup's files are in place, but ${errorMessage(err)}. Delete it before Paperboard starts again, or that start puts back the files from before the restore.` }).message,
                        });
                        return;
                    }
                    await swap.clear();
                });
                return record;
            } finally {
                await fs.promises.rm(staging, { recursive: true, force: true });
            }
        });
    }

    remove(panelId: string, target: string | null, backupId: string): Promise<void> {
        const shelf = this.locations.shelfFor(panelId);
        const running = this.running.get(key(panelId, target));
        if (running) throw conflict(`A backup ${running.kind === "create" ? "is being made" : "is being restored"} for this ${target === null ? "panel" : "target"}. Delete this one once it is done`);
        // one after another: each has to see what the last one left
        return this.removals.run(async () => removeBackup(shelf, await this.find(shelf, panelId, target, backupId)));
    }
}

const key = (panelId: string, target: string | null) => `${panelId}\n${target ?? ""}`;

const withoutStamp = ({ sentAt: _sentAt, ...progress }: BackupProgress & { sentAt: number }): BackupProgress => progress;
