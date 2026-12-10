// Panel backups. A backup is a copy of files from a panel's storage, plus a
// little JSON the panel hands over, kept at the backup location the user
// chose for the panel: a computer, Google Drive, OneDrive, Dropbox or an
// S3-compatible bucket. The panel's service decides what goes in (its beforeBackup hook)
// and keeps running throughout:
//
// 1. a backup is started, from anywhere (the panel, Blocks, the service)
// 2. beforeBackup stops what would write over the copy, and names its files
// 3. the files are copied as they are
// 4. afterBackup lets the panel carry on
// 5. the copy is uploaded
//
// A restore runs the other way: beforeRestore stops what uses the files,
// they are swapped for the backup's, and afterRestore hands the panel its
// JSON back to pick up from. The user chooses the location in a window
// Paperboard shows; a panel opens it with chooseLocation, never sets it.
import { getTransport, RPC_ROUTES } from "./ipc";
import { BACKUP_TARGET_RE, type BackupStatusAnswer } from "./protocol";
import { BACKUP_PROGRESS_EVENT, BACKUPS_EVENT } from "./channels";
import { requirePanelId } from "./panelIdentity";
import type { ComputerIcon } from "./system";
import { requestShell } from "./shellRequest";
import { whenChanged } from "./transport/whenChanged";
import { errorCode } from "./errors";

export interface BackupRecord {
    /** 2 for a backup made before v0.5, which is one whole archive */
    format: 2 | 3;
    /** sorts by creation time */
    id: string;
    panelId: string;
    /** what of the panel it is a backup of, as the panel names it (a game
     * server's id); null for a backup of the panel as a whole */
    target: string | null;
    /** ISO timestamp */
    createdAt: string;
    /** bytes of all its files; of its archive for a backup made before v0.5 */
    size: number;
    /** sha256 of its list of files, hex; of its archive for a backup made before v0.5 */
    sha256: string;
    /** the panel version that made the backup */
    panelVersion: string | null;
    label: string | null;
    /** the folder on its computer that paths are in; null for the panel's own storage */
    root: string | null;
    /** the files and folders of that folder it holds; "" is all of it */
    paths: string[];
    /** paths under those that were left out, and that a restore leaves as they are */
    exclude: string[];
    /** bytes of the files it copied; the rest are in the archives of earlier backups */
    added: number;
    /** the earlier backups whose archives hold the rest of its files */
    needs: string[];
    /** the computer it was made on; null for a backup made before v0.5 */
    computer: { id: string; name: string } | null;
    /** what it is a backup of, as beforeBackup named it */
    name: string | null;
}

/** What a backup holds, as the panel's beforeBackup names it. */
export interface BackupContents {
    /** files and folders in the panel's storage, relative to it with "/"
     * between names; "" is the whole storage. None may hold another. It
     * may be empty when `data` is all there is to keep. */
    paths: string[];
    /** paths under `paths` to leave out; a restore leaves them as they are
     * (a game install the panel downloads again) */
    exclude?: string[];
    /** file names left out wherever they are, such as a lock a running
     * program holds */
    skip?: string[];
    /** JSON the panel gets back in afterRestore, such as the settings the
     * files go with */
    data?: unknown;
    /** what it is a backup of, for people (a game server's name) */
    name?: string;
    /** a folder of the computer, as a whole path, that `paths` are in instead
     * of the panel's storage. Its backups are never restored over it: their
     * files are copied where they are wanted (backupApi.copy). */
    root?: string;
}

/** How the copy of a backup ended, as afterBackup hears it: carry on either way. */
export type BackupCopied = { target: string | null } & ({ ok: true } | { ok: false; error: string });

/** How a restore ended, as afterRestore hears it. On ok the files are the
 * backup's and data is what beforeBackup handed over (null when none); on
 * failure they are back as they were. */
export type RestoreEnded = { target: string | null; backup: BackupRecord } & ({ ok: true; data: unknown } | { ok: false; error: string });

/** Where a restored backup's files go, as beforeRestore may answer it. */
export interface RestorePlace {
    /** by the backup's own path, the one in the panel's storage it goes to */
    paths?: Record<string, string>;
}

export interface BackupLocation {
    id: string;
    /** "local" is the computer's own folder, "computer" another paired one's, by its id; "device" a storage device of one of them */
    kind: "local" | "computer" | "device" | "s3" | "gdrive" | "onedrive" | "dropbox";
    label: string;
    /** what kind of computer it is, for one that is a computer */
    icon?: ComputerIcon;
    /** where it is, for people: a folder, a bucket, an account */
    detail: string;
    /** false for computers, which are locations by being paired */
    removable: boolean;
    /** false where it can't be backed up to: another computer's storage device */
    usable: boolean;
}

/** A drive plugged into a computer that holds Paperboard's backups but isn't a location that computer uses. */
export interface FoundDrive {
    /** its id on that computer, as devicesApi lists it */
    deviceId: string;
    name: string;
    /** the location it is already, another computer's (one that's lost, or that it was moved from); null when it's none */
    location: BackupLocation | null;
}

/** the backups at one location, of every computer that keeps some there */
export interface BackupsAtLocation {
    location: BackupLocation;
    backups: BackupRecord[];
    /** why it couldn't be read; null when it could */
    error: string | null;
}

/** a file or folder in a backup */
export interface BackupEntry {
    name: string;
    kind: "file" | "folder";
    /** bytes; null for a folder */
    size: number | null;
    /** when it was last changed, in ms; null for a folder */
    modified: number | null;
}

/** one folder of what a backup holds */
export interface BackupFolder {
    record: BackupRecord;
    entries: BackupEntry[];
    /** what beforeBackup handed over */
    data: unknown;
}

export function isBackupTarget(value: unknown): value is string {
    return typeof value === "string" && BACKUP_TARGET_RE.test(value);
}

/** a path in a panel's storage as backups name it: relative, "/" between
 * names, none of them empty, "." or ".."; "" is the storage itself */
export function isBackupPath(value: unknown): value is string {
    if (typeof value !== "string" || value.length > 1024) return false;
    if (value === "") return true;
    // eslint-disable-next-line no-control-regex
    if (/[\\\u0000-\u001f]/.test(value)) return false;
    return value.split("/").every((name) => name !== "" && name !== "." && name !== "..");
}

/**
 * What a running backup or restore is doing:
 * - `preparing`: the panel gets ready (a game server saves its world)
 * - `packing`: the files are compressed into one archive
 * - `resuming`: the panel carries on
 * - `saving`: the archive goes to the backup location
 * - `downloading`, `checking`, `unpacking`: a restore fetches, verifies and opens the archive
 * - `restoring`: the panel's files are swapped for the backup's
 */
export type BackupStep = "preparing" | "packing" | "resuming" | "saving" | "downloading" | "checking" | "unpacking" | "restoring";

export interface BackupProgress {
    panelId: string;
    /** as in BackupRecord */
    target: string | null;
    kind: "create" | "restore" | "copy";
    step: BackupStep;
    /** bytes done and expected in this step; null when the step cannot be measured */
    done: number | null;
    total: number | null;
}

/** a change in a panel's running backup; progress is null once it ends */
export interface BackupProgressChange {
    panelId: string;
    target: string | null;
    progress: BackupProgress | null;
}

/** the share of the step done, from 0 to 1; null when it cannot be measured */
export function backupProgressFraction(progress: Pick<BackupProgress, "done" | "total">): number | null {
    if (progress.done === null || progress.total === null) return null;
    if (progress.total <= 0) return 1;
    return Math.min(1, Math.max(0, progress.done / progress.total));
}

const STEP_LABELS: Record<BackupStep, string> = {
    preparing: "Getting ready",
    packing: "Compressing",
    resuming: "Finishing up",
    saving: "Saving",
    downloading: "Downloading",
    checking: "Checking",
    unpacking: "Unpacking",
    restoring: "Restoring files",
};

/** what a step is called, for people: "Compressing" */
export function backupStepLabel(step: BackupStep): string {
    return STEP_LABELS[step];
}

/** the step and how far along it is, for people: "Compressing 42%" */
export function backupProgressText(progress: Pick<BackupProgress, "step" | "done" | "total">): string {
    const fraction = backupProgressFraction(progress);
    return fraction === null ? `${STEP_LABELS[progress.step]}…` : `${STEP_LABELS[progress.step]} ${Math.floor(fraction * 100)}%`;
}

/** why a running backup's progress can't be heard; null once it can again */
export type BackupProgressLost = (why: string | null) => void;

export interface BackupStatus {
    /** null until the user chooses where this panel's backups go */
    location: BackupLocation | null;
    /** the backup or restore of this target running now; null when none is */
    progress: BackupProgress | null;
}

export interface BackupLocationUsage {
    /** bytes Paperboard backups take at the location */
    used: number;
    /** bytes still free there; null when the location reports no limit */
    available: number | null;
}

export type ChooseBackupLocationResult = { status: "chosen"; location: BackupLocation } | { status: "canceled" };

export class BackupLocationError extends Error {
    constructor(
        readonly code: "busy" | "unavailable" | "failed",
        message: string,
    ) {
        super(message);
        this.name = "BackupLocationError";
    }
}

const status = (r: BackupStatusAnswer): BackupStatus => ({ location: r.location, progress: r.progress });

/** which of the panel's backups a call means: a target, or the panel's own */
export interface BackupTarget {
    /** the panel's own name for what is backed up (a game server's id);
     * left out for backups of the panel as a whole */
    target?: string;
}

/** a backup of the panel's, at its target's location unless one is named */
export interface BackupAt extends BackupTarget {
    locationId?: string;
}

/** where a backup's files are copied */
export interface BackupCopy {
    /** a folder on the computer, as a whole path */
    into: string;
    /** the files and folders to copy; all of them when left out */
    paths?: string[];
    /** "archive" makes one .tar.gz of them; "files" when left out */
    as?: "files" | "archive";
    /** what happens to one whose name is taken: both are kept when left out.
     * A folder that is replaced keeps the files the backup doesn't have. */
    exists?: "replace" | "keep-both";
    /** what an archive is called, without its ending */
    name?: string;
}

function atOf(options: BackupAt | undefined): { target?: string; locationId?: string } {
    return { ...targetOf(options), ...(options?.locationId === undefined ? {} : { locationId: options.locationId }) };
}

function targetOf(options: BackupTarget | undefined): { target?: string } {
    if (options?.target === undefined) return {};
    if (!isBackupTarget(options.target)) throw new Error("A backup target is a short id: letters, digits, '.', '_' and '-'");
    return { target: options.target };
}

export const createBackupApi = (scope?: string) => ({
    /** where the panel's backups go, and the target's running backup */
    status: async (appId: string, options?: BackupTarget): Promise<BackupStatus> =>
        status(await RPC_ROUTES["backup-status"].call(scope, { panelId: requirePanelId(appId), ...targetOf(options) })),

    /** the target's backups, newest first */
    list: (appId: string, options?: BackupTarget): Promise<BackupRecord[]> =>
        RPC_ROUTES["backup-list"].call(scope, { panelId: requirePanelId(appId), ...targetOf(options) }),

    /** backs the target up now, as the panel's beforeBackup names it. A
     * `signal` that aborts stops it: nothing of it is kept, and the panel's
     * afterBackup lets the target carry on as it was. */
    create: (appId: string, options: BackupTarget & { label?: string; signal?: AbortSignal } = {}): Promise<BackupRecord> =>
        RPC_ROUTES["backup-create"].call(scope, { panelId: requirePanelId(appId), ...targetOf(options), label: options.label }, options.signal),

    /** every backup at every location, whichever computer made it: a
     * panel's, or with null every panel's. A location that can't be read
     * answers why instead. */
    everywhere: (appId: string | null): Promise<BackupsAtLocation[]> =>
        RPC_ROUTES["backup-everywhere"].call(scope, appId === null ? {} : { panelId: requirePanelId(appId) }),

    /** one folder of what a backup holds; "" is the top */
    contents: (appId: string, backupId: string, folder: string, options?: BackupAt): Promise<BackupFolder> =>
        RPC_ROUTES["backup-contents"].call(scope, { panelId: requirePanelId(appId), ...atOf(options), backupId, folder }),

    /** copies a backup's files into a folder of the computer; resolves with
     * what they are called there */
    copy: async (appId: string, backupId: string, to: BackupCopy, options?: BackupAt): Promise<string[]> =>
        (await RPC_ROUTES["backup-copy"].call(scope, { panelId: requirePanelId(appId), ...atOf(options), backupId, into: to.into, paths: to.paths, as: to.as ?? "files", exists: to.exists ?? "keep-both", name: to.name })).made,

    /** Puts the target's files back as the backup has them. `from` names a
     * backup that isn't in the target's own history, such as one another
     * computer made: its files go where the panel's beforeRestore says. It
     * takes no signal: a restore is never stopped halfway. */
    restore: (appId: string, backupId: string, options?: BackupTarget & { from?: { target?: string; locationId: string } }): Promise<BackupRecord> =>
        RPC_ROUTES["backup-restore"].call(scope, { panelId: requirePanelId(appId), ...targetOf(options), backupId, from: options?.from }),

    delete: (appId: string, backupId: string, options?: BackupAt): Promise<void> =>
        RPC_ROUTES["backup-delete"].call(scope, { panelId: requirePanelId(appId), ...atOf(options), backupId }),

    /** Hears that the panel's backups (any target's) or where they go
     * changed, and that the connection came back, when they may have. */
    onChanged: (appId: string | null, listener: () => void): (() => void) =>
        whenChanged(BACKUPS_EVENT, listener, scope, (change) => appId === null || change.panelId === null || change.panelId === appId),

    /** every backup or restore running now for the panel, any target */
    progress: (appId: string): Promise<BackupProgress[]> =>
        RPC_ROUTES["backup-progress"].call(scope, { panelId: requirePanelId(appId) }),

    /**
     * Hears the panel's running backups and restores (any target) move on a
     * step, and end; returns the unsubscribe. onLost hears why progress
     * can't be heard (the connection failed or dropped), and null once it
     * can again: show it, then read progress() again.
     */
    onProgress: (appId: string, listener: (change: BackupProgressChange) => void, options: { onLost?: BackupProgressLost } = {}): (() => void) => {
        const panelId = requirePanelId(appId);
        const transport = getTransport(scope);
        const off = transport.subscribeEvent(BACKUP_PROGRESS_EVENT, (change) => {
            if (change.panelId === panelId) listener({ panelId, target: change.target, progress: change.progress });
        });
        const onLost = options.onLost;
        let lost: string | null = null;
        const onStatus = (s: { connected: boolean; error?: string }) => {
            const why = s.connected ? null : (s.error ?? "The connection to the Paperboard Server dropped");
            // a drop that is still a drop says nothing new
            if ((why === null) === (lost === null)) return;
            lost = why;
            onLost?.(why);
        };
        if (onLost) transport.onStatus(onStatus);
        transport.keepConnected();
        return () => {
            off();
            if (onLost) transport.offStatus(onStatus);
        };
    },

    /** Shows Paperboard's backup location window for this panel, or for one
     * of its targets. The first choice is the panel's: targets start out
     * with it. Call it from the panel page, not a widget. */
    chooseLocation: (appId: string, options?: BackupTarget): Promise<ChooseBackupLocationResult> =>
        requestShell<ChooseBackupLocationResult>({
            type: "paperboard:backup-location",
            fields: { panelId: requirePanelId(appId), computerId: scope, ...targetOf(options) },
            unavailable: () => new BackupLocationError("unavailable", "Choosing a backup location needs a panel shown in Paperboard"),
            widget: () => new BackupLocationError("unavailable", "A widget cannot choose a backup location; open its panel instead"),
            busy: () => new BackupLocationError("busy", "The backup location window is already open"),
            parse: (result: any) => {
                if (result?.status === "canceled") return { status: "canceled" };
                if (result?.status === "chosen" && result.location && typeof result.location.id === "string") {
                    return { status: "chosen", location: result.location };
                }
                if (result?.status === "failed") return new BackupLocationError("failed", String(result.message ?? "Choosing a backup location failed"));
                return new BackupLocationError("failed", "The shell sent a malformed backup location result");
            },
        }),
});

export const backupApi = createBackupApi();

export type NewBackupLocation =
    | { kind: "s3"; label: string; endpoint: string; region: string; bucket: string; prefix?: string; accessKeyId: string; secretAccessKey: string; pathStyle?: boolean }
    | { kind: "gdrive"; label: string; clientId: string; clientSecret: string; refreshToken: string }
    | { kind: "onedrive" | "dropbox"; label: string; clientId: string; refreshToken: string }
    /** a storage device of the computer it's added on, by its id there (devicesApi) */
    | { kind: "device"; label: string; deviceId: string };

/**
 * Whether a backup failed because its location isn't there right now: a
 * storage device that isn't plugged in. It isn't a failure: try again once
 * createDeviceApi().onChanged says a device was plugged in.
 */
export const isLocationAway = (err: unknown): boolean => errorCode(err) === "UNAVAILABLE";

/** Paperboard's own settings: the locations a computer offers. These need
 * the host's credential; a panel's is refused. */
export const backupLocationsApi = {
    list: (scope?: string): Promise<BackupLocation[]> => RPC_ROUTES["backup-locations"].call(scope, {}),
    /** why the computer's locations file cannot be used; null when it can */
    problem: (scope?: string): Promise<string | null> => RPC_ROUTES["backup-locations-problem"].call(scope, {}),
    /** sets an unreadable locations file aside (it is kept) and starts a
     * fresh list; panels that used a location choose again */
    recover: (scope?: string): Promise<{ keptAs: string }> => RPC_ROUTES["backup-locations-recover"].call(scope, {}),
    usage: (locationId: string, scope?: string): Promise<BackupLocationUsage> => RPC_ROUTES["backup-location-usage"].call(scope, { locationId }),
    add: (location: NewBackupLocation, scope?: string): Promise<BackupLocation> => RPC_ROUTES["backup-location-add"].call(scope, { location }),
    remove: (locationId: string, scope?: string): Promise<void> => RPC_ROUTES["backup-location-remove"].call(scope, { locationId }),
    /** the drives plugged into the computer that hold backups it doesn't use: add one with add({ kind: "device" }), or take one over with useHere */
    found: (scope?: string): Promise<FoundDrive[]> => RPC_ROUTES["backup-locations-found"].call(scope, {}),
    /** a drive another computer used, plugged into this one now: this one uses it from now on, as the same location */
    useHere: (locationId: string, scope?: string): Promise<BackupLocation> => RPC_ROUTES["backup-location-use-here"].call(scope, { locationId }),
    /** where the panel's backups go, or one target's; null clears the choice */
    setForPanel: async (panelId: string, locationId: string | null, scope?: string, options?: BackupTarget): Promise<BackupStatus> =>
        status(await RPC_ROUTES["backup-panel-location-set"].call(scope, { panelId: requirePanelId(panelId), ...targetOf(options), locationId })),
    /** hears that the locations changed, and that the connection came back, when they may have */
    onChanged: (listener: () => void, scope?: string): (() => void) => whenChanged(BACKUPS_EVENT, listener, scope),
};
