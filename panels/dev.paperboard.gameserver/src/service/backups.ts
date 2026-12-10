// Each server's backups. A backup's target is the server's id; Game Server
// backs up one server at a time. Paperboard asks the service what a backup
// holds and when to carry on (the hooks below), and copies the files while
// the service keeps running:
//
// - beforeBackup readies the server's folder (Minecraft pauses saving, a
//   game that can't be copied while it runs saves and stops) and names it,
//   with its game and settings as the backup's data
// - afterBackup lets the server carry on: saving resumes, or it starts again
// - beforeRestore stops the server; afterRestore applies the backup's
//   settings, picks up its files, and starts the server again if it ran
//
// A new server can be made from any backup the computer reaches, another
// computer's too (New Server's From a Backup). It becomes one of the servers
// in afterRestore, once its files are in place: a restore that fails, or a
// service that dies during it, leaves no half of one.
//
// Every backup Game Server makes goes through backUp here, whether the
// page, a block or the routine schedule asked, so its Blocks events fire
// for each; a routine one that waits for its drive never started, so it fires
// none. The routine schedule is each server's own (backupSchedule.ts),
// run from one timer in this service.
import { backupApi, createDeviceApi, errorMessage, isLocationAway, type BackupContents, type BackupRecord, type RestoreEnded, type RestorePlace } from "@mileniumhq/paperapi";
import type { Server, Settings } from "./server";
import { gameFor } from "../games";
import { assertHost } from "../games/serviceKit";
import { PANEL_ID } from "./contract";
import { fireBackupEnded, serverOperation } from "./blocks";
import { stopServerInstance } from "./lifecycle";
import { markResume, report, resumeIfMarked, settle, stoppedAndReleased } from "../games/serviceKit";
import { createServerId, isServerId, serverName } from "../servers";
import { backedUpServers, type BackedUpServer } from "../backedUpServers";
import { ROUTINE_BACKUP_LABEL, isRoutineLabel, readScheduleChoice, routineBackupsToPrune, type BackupSchedule, type BackupScheduleChoice } from "../backupSchedule";

export interface BackupsHost {
    /** the server an id names; throws when there is none */
    server(id: string): Server;
    servers(): readonly Server[];
    /** what a server whose folder is the panel's whole storage (the legacy server) leaves out: the panel's own folders */
    panelFolders(): string[];
    /** maps the server's saved schedule in one config write; gives what was saved, null for a server since removed */
    saveSchedule(server: Server, change: (current: BackupSchedule | null) => BackupSchedule | null): Promise<BackupSchedule | null>;
    /** replaces the server's saved settings in one config write */
    replaceSettings(server: Server, settings: Settings): Promise<void>;
    /** reads the server's settings and files again, as its setup does, while it is stopped */
    reload(server: Server): Promise<void>;
    /** refuses a new server the computer has no room for, or whose id is taken; gives its folder */
    newServerFolder(id: string): string;
    /** adds a server whose files are in its folder already */
    adopt(server: RestoredServer): Promise<Server>;
}

/** a server made from a backup */
export interface RestoredServer {
    id: string;
    name: string;
    game: string;
    settings: Settings;
}

/** what a backup of a server hands over */
interface ServerData {
    /** null in a backup made before v0.5, which has only the settings */
    game: string | null;
    settings: Settings;
}

const isSettings = (value: unknown): value is Settings => typeof value === "object" && value !== null && !Array.isArray(value);

function serverData(record: Pick<BackupRecord, "format">, data: unknown): ServerData {
    const { game, settings } = record.format === 2 ? { game: null, settings: data } : isSettings(data) ? data : {};
    if (!isSettings(settings) || (game !== null && typeof game !== "string")) throw new Error("The backup holds no settings for this server");
    return { game, settings };
}

/** the server a backup or restore is for */
function targeted(host: BackupsHost, target: string | null): Server {
    if (target === null) throw new Error("Game Server backs up one server at a time; choose a server");
    return host.server(target);
}

/** the server a backup or restore is for, if it can take one now */
function serverFor(host: BackupsHost, target: string | null): Server {
    const server = targeted(host, target);
    if (server.removing) throw new Error("This server was removed or is being removed");
    if (server.backupHold) throw new Error(`${server.name} is already being ${server.backupHold === "backup" ? "backed up" : "restored"}`);
    if (server.game.isMutating()) throw new Error(`${server.name} is installing or changing its files; try again once that finishes`);
    const status = server.state.serverStatus;
    if (status !== "online" && status !== "offline") throw new Error(`${server.name} is starting or stopping; try again once it has finished`);
    return server;
}

/** What a backup of the server holds: its folder, less what its game downloads again, and its settings. */
function contentsOf(host: BackupsHost, server: Server): BackupContents {
    const directory = server.stored.directory;
    const inFolder = (name: string) => (directory === "" ? name : `${directory}/${name}`);
    return {
        paths: [directory],
        // a folder that is the panel's whole storage holds the other servers and the panel's own records too
        exclude: [...(directory === "" ? host.panelFolders() : []), ...(server.game.backupExclude ?? []).map(inFolder)],
        skip: [...(server.game.backupSkip ?? [])],
        data: { game: server.definition.id, settings: server.settings } satisfies ServerData,
        name: server.name,
    };
}

/**
 * Ends the hold of a backup or restore that was refused, then lets the
 * server carry on as it was: saving resumes, or it starts again when the
 * preparation had stopped it. The hold goes first, or that start is refused.
 */
async function letGo(server: Server, what: string): Promise<void> {
    server.backupHold = null;
    await server.game.backup.after().catch((err) => report(server, `The server could not carry on after ${what}`, err));
    await resumeIfMarked(server, what);
}

/** a start already under way launches, or sees the hold and doesn't; either way it is over */
async function startSettled(server: Server): Promise<void> {
    // quiet: the start reports its own failure to its caller and the console
    await server.lifecycle.starting?.catch(() => {});
}

/** the servers being made from backups, by id */
const arriving = new Map<string, { name: string; folder: string }>();

export function backupHooks(host: BackupsHost) {
    return {
        async beforeBackup(target: string | null): Promise<BackupContents> {
            const server = serverFor(host, target);
            // held from here, with no await before it, so no start lands in the preparation
            server.backupHold = "backup";
            try {
                await startSettled(server);
                // the last run's cleanup puts back files the copy would catch half written
                await server.lifecycle.released;
                const contents = contentsOf(host, server);
                await server.game.backup.before();
                return contents;
            } catch (err) {
                await letGo(server, "the refused backup");
                throw err;
            }
        },
        async afterBackup(target: string | null): Promise<void> {
            const server = targeted(host, target);
            server.backupHold = null;
            await server.game.backup.after();
        },
        async beforeRestore(target: string | null, backup: Pick<BackupRecord, "paths">): Promise<RestorePlace | void> {
            const goesTo = (folder: string): RestorePlace | undefined => {
                const [from] = backup.paths;
                return from === undefined || from === folder ? undefined : { paths: { [from]: folder } };
            };
            const made = target === null ? undefined : arriving.get(target);
            if (made) return goesTo(made.folder);
            const server = serverFor(host, target);
            // held from here, with no await before it, so no start lands between the stop and the swap
            server.backupHold = "restore";
            try {
                await startSettled(server);
                if (server.game.backup.mode === "offline") await server.game.backup.before();
                else if (await server.process.exists(server.game.primaryProcessId)) {
                    // the marker is what says it ran: it starts again at the end, or once a service that died meanwhile is back
                    await markResume(server);
                    server.console.say("info", "[Server] Stopping to restore a backup...");
                    await stopServerInstance(server);
                }
                // the run's cleanup (afterStop) is done before the files are swapped
                await stoppedAndReleased(server, 90_000, `${server.name} to stop`);
                return goesTo(server.stored.directory);
            } catch (err) {
                await letGo(server, "the refused restore");
                throw err;
            }
        },
        async afterRestore(ended: RestoreEnded): Promise<void> {
            const made = ended.target === null ? undefined : arriving.get(ended.target);
            if (made) {
                // throwing takes the files away again
                if (ended.ok) await host.adopt({ id: ended.target!, name: made.name, ...newServerData(ended.backup, ended.data) });
                return;
            }
            const server = targeted(host, ended.target);
            if (!ended.ok) {
                // the files are as they were; a try that failed part way read the backup's
                try {
                    await host.reload(server);
                } finally {
                    server.backupHold = null;
                    await resumeIfMarked(server, "the restore that failed");
                }
                return;
            }
            // throwing puts the files back, and this hears the failure next
            const { game, settings } = serverData(ended.backup, ended.data);
            if (game !== null && game !== server.definition.id) throw new Error(`This is a backup of another game's server, and ${server.name} is ${server.definition.name}`);
            const previous = server.settings;
            await host.replaceSettings(server, settings);
            try {
                await host.reload(server);
            } catch (err) {
                await host.replaceSettings(server, previous);
                throw err;
            }
            server.backupHold = null;
            await resumeIfMarked(server, "the restore");
        },
    };
}

async function makeBackup(server: Server, label: string | null, signal?: AbortSignal): Promise<BackupRecord> {
    let record: BackupRecord;
    const failed = (what: string, err: unknown) => report(server, what, err);
    try {
        record = await backupApi.create(PANEL_ID, { target: server.id, ...(label ? { label } : {}), signal });
    } catch (err) {
        // a routine one whose drive isn't plugged in waits for it: it never started, so it didn't end;
        // one its caller stopped didn't fail
        if (!(label === ROUTINE_BACKUP_LABEL && isLocationAway(err)) && !signal?.aborted) fireBackupEnded(server.blocks, { ok: false, error: errorMessage(err) }, failed);
        throw err;
    }
    fireBackupEnded(server.blocks, { ok: true, backup: record }, failed);
    return record;
}

/**
 * Backs the server up now, as Back Up Now and Back Up the Server do; its Blocks events fire whether it works or fails.
 * A `signal` that aborts stops it: nothing of it is kept, no event fires, and the server carries on as it was.
 */
export function backUp(server: Server, label: string | null | undefined, signal?: AbortSignal): Promise<BackupRecord> {
    const name = label?.trim() || null;
    if (isRoutineLabel(name)) throw new Error(`"${ROUTINE_BACKUP_LABEL}" is kept for routine backups; choose another name`);
    return makeBackup(server, name, signal);
}

/** Puts one of the server's backups back: its files, and its settings. It is never stopped halfway. */
export function restoreBackup(server: Server, backupId: string): Promise<BackupRecord> {
    return backupApi.restore(PANEL_ID, backupId, { target: server.id });
}

/** the game and settings of a server a backup can make; throws when it can't make one here */
function newServerData(record: BackupRecord, data: unknown): { game: string; settings: Settings } {
    const { game, settings } = serverData(record, data);
    if (game === null) throw new Error("This backup was made by an older Paperboard, and only its own server can be restored from it");
    assertHost(gameFor(game));
    return { game, settings };
}

/** which backup a server is made from, as backupApi.everywhere lists it */
export interface NewFromBackup {
    id: string;
    name: string;
    backupId: string;
    /** the server it is a backup of, on the computer that made it */
    target: string;
    locationId: string;
}

/**
 * Makes a server from a backup. The caller names its id, so it can follow the
 * restore's progress. What the backup leaves out, the game's download, is
 * fetched once the server is there.
 */
export async function newFromBackup(host: BackupsHost, { id, name, backupId, target, locationId }: NewFromBackup): Promise<void> {
    if (!isServerId(id)) throw new Error("This is not a server's id");
    const named = serverName(name);
    const folder = host.newServerFolder(id);
    if (arriving.has(id)) throw new Error("This server is already being restored");
    const from = { target, locationId };
    arriving.set(id, { name: named, folder });
    try {
        // before the download, which may be large
        const { record, data } = await backupApi.contents(PANEL_ID, backupId, "", from);
        newServerData(record, data);
        await backupApi.restore(PANEL_ID, backupId, { target: id, from });
    } finally {
        arriving.delete(id);
    }
    const server = host.server(id);
    // one that was never set up is asked for its download in its setup
    if (!server.game.backupExclude?.length || server.settings.configured !== true || server.state.initFailure !== null) return;
    if (!server.game.installUpdate) throw new Error(`${server.definition.name} leaves its install out of backups, and can't install it again`);
    server.console.say("info", `[Paperboard] Restored from a backup. Downloading ${server.definition.name}, which backups leave out...`);
    void serverOperation(server, () => server.game.installUpdate!())
        .then(() => server.console.say("info", `[Paperboard] ${server.definition.name} is downloaded. Start the server when you're ready.`))
        .catch((err) => report(server, `${server.definition.name} could not be downloaded; install it from Versions`, err));
}

/** The servers this computer reaches backups of, and why any location of theirs couldn't be read. */
export async function backedUp(): Promise<{ servers: BackedUpServer[]; unread: string[] }> {
    const locations = await backupApi.everywhere(PANEL_ID);
    return {
        servers: backedUpServers(locations),
        unread: locations.flatMap(({ location, error }) => (error === null ? [] : [`${location.label}: ${error}`])),
    };
}

/** Makes a server from the newest backup of one that was backed up (its BackedUpServer key); gives its id. */
export async function newFromNewest(host: BackupsHost, key: string, name: string): Promise<string> {
    const { servers, unread } = await backedUp();
    const newest = servers.find((server) => server.key === key)?.backups[0];
    if (!newest) throw new Error(["No backup of this server can be reached", ...unread].join(". "));
    const id = createServerId();
    await newFromBackup(host, { id, name, backupId: newest.record.id, target: newest.record.target!, locationId: newest.location.id });
    return id;
}

/** Deletes one of the server's backups. */
export function deleteBackup(server: Server, backupId: string): Promise<void> {
    return backupApi.delete(PANEL_ID, backupId, { target: server.id });
}

/** a routine backup that failed tries again this soon */
const RETRY_MS = 15 * 60 * 1000;
/** the timer wakes at least this often, so a changed clock is noticed */
const MAX_SLEEP_MS = 60 * 60 * 1000;
const hours = (n: number) => n * 60 * 60 * 1000;
const ROUTINE_FAILED = "The routine backup failed";

/**
 * Each server's routine backups, run from one timer, one server at a time.
 * One whose location isn't there (a drive that isn't plugged in) waits, and
 * runs when a device is plugged in or the backups say something changed.
 */
export function routineBackups(host: BackupsHost, now = () => Date.now()) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running: Promise<void> | null = null;
    let stopped = false;
    let backoffUntil = 0;
    /** the waiting ones are tried on the next run */
    let woken = false;
    let offChanged: (() => void) | null = null;
    /** devices are only looked at while someone listens: only while a backup waits for one */
    let offDevices: (() => void) | null = null;

    const scheduleOf = (server: Server) => server.stored.backupSchedule ?? null;
    const waits = (server: Server) => scheduleOf(server)?.waiting !== undefined;

    function arm(): void {
        if (stopped || running) return;
        if (timer) clearTimeout(timer);
        const waiting = host.servers().some(waits);
        if (waiting) offDevices ??= createDeviceApi().onChanged(wake);
        else {
            offDevices?.();
            offDevices = null;
        }
        const next = Math.min(...host.servers().filter((server) => woken || !waits(server)).map((server) => Date.parse(scheduleOf(server)?.nextRunAt ?? "")).filter(Number.isFinite));
        const due = Number.isFinite(next) ? next - now() : MAX_SLEEP_MS;
        const delay = Math.min(MAX_SLEEP_MS, Math.max(1000, due, backoffUntil - now()));
        timer = setTimeout(() => {
            timer = null;
            const waitingToo = woken;
            woken = false;
            running = runDue(waitingToo).finally(() => {
                running = null;
                arm();
            });
        }, delay);
    }

    /** something changed where backups go: the ones waiting are tried again */
    function wake(): void {
        if (!host.servers().some(waits)) return;
        woken = true;
        arm();
    }

    async function runDue(waitingToo: boolean): Promise<void> {
        const due = host.servers()
            .filter((server) => (waitingToo || !waits(server)) && Date.parse(scheduleOf(server)?.nextRunAt ?? "") <= now())
            .sort((a, b) => Date.parse(scheduleOf(a)!.nextRunAt) - Date.parse(scheduleOf(b)!.nextRunAt));
        for (const server of due) {
            if (stopped) return;
            await runOne(server);
        }
    }

    /** removes the server's routine backups beyond the newest `keep`; its other backups stay */
    async function prune(server: Server, keep: number): Promise<string | null> {
        try {
            for (const record of routineBackupsToPrune(await backupApi.list(PANEL_ID, { target: server.id }), keep)) {
                await backupApi.delete(PANEL_ID, record.id, { target: server.id });
            }
            return null;
        } catch (err) {
            return `Backed up, but older routine backups were not removed: ${errorMessage(err).slice(0, 400)}`;
        }
    }

    async function runOne(server: Server): Promise<void> {
        const schedule = scheduleOf(server);
        // removed, maybe while another server's backup ran
        if (!schedule || server.removing) return;
        let result: BackupSchedule["last"];
        let retrySoon = false;
        let waiting: string | null = null;
        try {
            // the pruning too: a server removed meanwhile keeps its backups
            const message = await serverOperation(server, async () => {
                await makeBackup(server, ROUTINE_BACKUP_LABEL);
                // as it is set now: one changed while the backup ran deletes nothing by the old count
                const kept = scheduleOf(server)?.keep;
                return kept === undefined ? null : prune(server, kept);
            });
            result = { at: new Date(now()).toISOString(), ok: message === null, message };
            if (message === null) settle(server, ROUTINE_FAILED);
            else report(server, ROUTINE_FAILED, new Error(message));
        } catch (err) {
            if (isLocationAway(err)) {
                // not a failure: it stays due, and runs once the location is back
                waiting = errorMessage(err).slice(0, 500);
            } else {
                retrySoon = true;
                result = { at: new Date(now()).toISOString(), ok: false, message: errorMessage(err).slice(0, 500) };
                report(server, ROUTINE_FAILED, err);
            }
        }
        try {
            await host.saveSchedule(server, (current) => {
                if (!current) return current;
                const { waiting: _was, ...rest } = current;
                if (waiting !== null) return { ...rest, waiting };
                return {
                    ...rest,
                    last: result,
                    // a schedule changed meanwhile keeps the time it was given
                    nextRunAt: current.nextRunAt === schedule.nextRunAt
                        ? new Date(now() + (retrySoon ? Math.min(RETRY_MS, hours(current.everyHours)) : hours(current.everyHours))).toISOString()
                        : current.nextRunAt,
                };
            });
        } catch (err) {
            // the backup stays due in the saved servers; waiting keeps it from running again at once
            backoffUntil = now() + RETRY_MS;
            report(server, "The routine backup's result could not be saved", err);
        }
    }

    return {
        /** starts the timer; the service calls it once its servers are set up */
        start(): void {
            offChanged ??= backupApi.onChanged(PANEL_ID, wake);
            // a drive plugged in while the service was off: the waiting ones are tried once
            woken = true;
            arm();
        },
        stop(): void {
            stopped = true;
            offChanged?.();
            offChanged = null;
            offDevices?.();
            offDevices = null;
            if (timer) clearTimeout(timer);
            timer = null;
        },
        /**
         * Turns the server's routine backups on, changes what is given of them, or (with null)
         * turns them off. The first is one interval away; changing only how
         * many are kept leaves the next one when it was.
         */
        async set(server: Server, given: Partial<BackupScheduleChoice> | null): Promise<BackupSchedule | null> {
            if (given && !(await backupApi.status(PANEL_ID, { target: server.id })).location) throw new Error("Choose where this server's backups go first");
            const saved = await host.saveSchedule(server, (current) => {
                if (!given) return null;
                if (!current && (given.everyHours === undefined || given.keep === undefined)) throw new Error("Routine backups were turned off in another window");
                const choice = readScheduleChoice({ everyHours: given.everyHours ?? current?.everyHours, keep: given.keep ?? current?.keep });
                return {
                    ...choice,
                    nextRunAt: current && current.everyHours === choice.everyHours ? current.nextRunAt : new Date(now() + hours(choice.everyHours)).toISOString(),
                    last: current?.last ?? null,
                };
            });
            arm();
            return saved;
        },
    };
}
