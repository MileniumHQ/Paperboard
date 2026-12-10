// Game Server's blocks for the Blocks panel. Each server is
// a Blocks project of its own; what every game shares is here, and a game
// adds its own through its service's blocks().
import type { Server } from "./server";
import type { BlockCommandDefinition, BlockEventDefinition, BlockInputDefinition, BlockRunContext, BlockSet, BlockTypeDefinition, BlockValueDefinition, BlocksProjectHandle } from "@mileniumhq/paperapi";
import { backupApi, backupProgressFraction, blockFile, blockFileBytes, MAX_BLOCK_FILE_BYTES, mediaTypeOf, type BackupRecord, type BackupStep, type BlockFile, type CallInput, type CallsOf } from "@mileniumhq/paperapi";
import { MAX_BUFFERED_ENTRIES, PANEL_ID, type ChatMessage, type GameServerState } from "./types";
import { TRIGGER_IDS, type CallName, type TriggerId, type gameServerContract } from "./contract";
import { assertSetUp, restartServerInstance, sendServerCommand, startServerInstance, stopToOffline } from "./lifecycle";
import { listLogFiles, readLogFile } from "./logs";
import { sayInChat } from "./calls";
import { automationView, readAutomation, writeAutomation } from "./automation";
import { assertGameCall } from "../games";
import type { GameOption } from "../games/types";
import { assertEulaAccepted, EULA_TYPE } from "./eula";
import { backUp, restoreBackup } from "./backups";
import { BLOCKS_BACKUP_LABEL, MAX_ROUTINE_BACKUPS_KEPT, ROUTINE_BACKUP_HOURS, type BackupSchedule, type BackupScheduleChoice } from "../backupSchedule";
import { randomUUID } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import * as nodePath from "node:path";
import { addonStageDir } from "../core/addonUpload";

/**
 * A player, by the name the server knows them by. The panel's own type.
 * Whether they're online depends on the server asking, so it's per project.
 */
function playerType(onlinePlayers: (server: string) => readonly string[], servers: () => readonly string[]): BlockTypeDefinition<string> {
    return {
        id: "player",
        name: "Player",
        icon: "person",
        base: "text",
        // who's online: on the block's server, or on any; someone offline is typed in a text block
        choices: ({ project }) => [...new Set(project ? onlinePlayers(project) : servers().flatMap((s) => onlinePlayers(s)))].map((name) => ({ label: name, value: name })),
        fields: {
            online: {
                type: "boolean",
                name: "Online",
                description: "On this server, right now",
                perProject: true,
                resolve: (name, { project }) => onlinePlayers(project!).includes(name),
            },
        },
    };
}

// A backup is its record as Paperboard keeps it, passed as it is.
const BACKUP_TYPE: BlockTypeDefinition<BackupRecord> = {
    id: "backup",
    name: "Backup",
    icon: "backup",
    base: "object",
    fields: {
        id: { type: "text", name: "ID" },
        name: { type: "text", name: "Name", description: "A backup nobody named has none", optional: true, resolve: (record) => record.label ?? null },
        created: { type: "timestamp", name: "Created", resolve: (record) => Date.parse(record.createdAt) },
        size: { type: "number", name: "Size", description: "In bytes" },
    },
};

const BACKUP_EVENTS = { finished: "backup-finished", failed: "backup-failed" } as const;

const LOG_FILE_TYPE: BlockTypeDefinition = {
    id: "log-file",
    name: "Log File",
    icon: "description",
    base: "object",
    fields: {
        name: { type: "text", name: "Name" },
        size: { type: "number", name: "Size", description: "In bytes" },
        modified: { type: "timestamp", name: "Modified" },
    },
};

const AUTOMATION_TYPE: BlockTypeDefinition = {
    id: "automation",
    name: "Automation",
    icon: "autorenew",
    description: "What a server does on its own",
    base: "object",
    fields: {
        "restart-after-crash": { type: "boolean", name: "Restart After a Crash" },
        "daily-restart": { type: "text", name: "Daily Restart", description: "The hour it restarts each day, as 04:00; none when it doesn't", optional: true },
        "automatic-updates": { type: "boolean", name: "Automatic Updates", description: "Always off for a game that can't update itself" },
        "time-zone": { type: "text", name: "Time Zone", description: "The computer's, which the daily restart hour is on" },
    },
};

const ROUTINE_BACKUPS_TYPE: BlockTypeDefinition = {
    id: "routine-backups",
    name: "Routine Backups",
    icon: "event_repeat",
    description: "The backups a server makes on its own, every so many hours",
    base: "object",
    fields: {
        "every-hours": { type: "number", name: "Every Hours", description: "How many hours apart they run" },
        keep: { type: "number", name: "Keep", description: "How many of them are kept" },
        next: { type: "timestamp", name: "Next", description: "When the next one is due" },
    },
};

const UPDATE_TYPE: BlockTypeDefinition = {
    id: "update",
    name: "Update",
    icon: "update",
    description: "Whether a newer build of a server's game is out",
    base: "object",
    fields: {
        installed: { type: "text", name: "Installed", description: "The build the server has; none before its first install", optional: true },
        latest: { type: "text", name: "Latest", description: "The newest build there is" },
        available: { type: "boolean", name: "Available", description: "True when the server has an older build than the newest" },
    },
};

const WORLD_TYPE: BlockTypeDefinition = {
    id: "world",
    name: "World",
    icon: "public",
    base: "object",
    fields: {
        name: { type: "text", name: "Name" },
        active: { type: "boolean", name: "Active", description: "The world the server starts with" },
        generated: { type: "boolean", name: "Generated", description: "False until the server first starts with it" },
        nether: { type: "boolean", name: "Has the Nether", description: "Only a Minecraft world has one", optional: true },
        end: { type: "boolean", name: "Has the End", description: "Only a Minecraft world has one", optional: true },
    },
};

/** The types every game's blocks use, reading who's online on each server. A game adds its own through blockTypes(). */
export function sharedTypes(onlinePlayers: (server: string) => readonly string[], servers: () => readonly string[]): BlockTypeDefinition[] {
    return [playerType(onlinePlayers, servers), BACKUP_TYPE, LOG_FILE_TYPE, AUTOMATION_TYPE, ROUTINE_BACKUPS_TYPE, UPDATE_TYPE, WORLD_TYPE, EULA_TYPE];
}

/** The server's automation as its value reads. */
function automationValue(ctx: Server) {
    const view = automationView(ctx, readAutomation(ctx));
    return {
        "restart-after-crash": view.restartAfterCrash,
        "daily-restart": view.dailyRestart,
        "automatic-updates": view.canUpdate && view.autoUpdate,
        "time-zone": view.timeZone,
    };
}

const DAILY_RESTART_CHOICES = [
    { label: "never", value: "never" },
    ...Array.from({ length: 24 }, (_, hour) => {
        const at = `${String(hour).padStart(2, "0")}:00`;
        return { label: `at ${at}`, value: at };
    }),
];

/**
 * Starts a server, as Start the Server does: done once it is online. A start
 * that ends offline first (a crash, a missing file) fails, since a flow after
 * it would act on a server that isn't there. A stopped run stops waiting; the
 * server keeps starting. One whose agreement isn't accepted names the block
 * that accepts it.
 */
export async function startFromBlocks(ctx: Server, signal?: AbortSignal): Promise<void> {
    // what's missing first: an agreement accepted on a server with no game wouldn't start it
    assertSetUp(ctx);
    await assertEulaAccepted(ctx, "blocks");
    await startServerInstance(ctx);
    await new Promise<void>((resolve, reject) => {
        const end = (settle: () => void) => {
            unwatch();
            signal?.removeEventListener("abort", aborted);
            settle();
        };
        const check = () => {
            const status = ctx.state.serverStatus;
            if (status === "online") end(resolve);
            else if (status === "offline") end(() => reject(new Error(`${ctx.name} stopped before it was online. Logs has what it printed.`)));
        };
        const aborted = () => end(() => reject(signal!.reason));
        const unwatch = ctx.watchState(check);
        signal?.addEventListener("abort", aborted, { once: true });
        if (signal?.aborted) aborted();
        else check();
    });
}

/** Stops a server, as Stop the Server does: done once it is offline, so a Start after it starts it. */
export async function stopFromBlocks(ctx: Server): Promise<void> {
    if (ctx.state.serverStatus === "restarting") throw new Error("The server is restarting; stop it once it is online");
    await stopToOffline(ctx, "the server");
}

/** Restarts a server that is online, as Restart the Server does. */
export async function restartFromBlocks(ctx: Server): Promise<void> {
    if (ctx.state.serverStatus !== "online") throw new Error("The server is not online, so it can't restart");
    await restartServerInstance(ctx);
}

// the share of a whole backup or restore each measured step fills, in the order they run: each step's
// own progress starts again from 0, so the block's fill is the steps' shares added up, never going back
const BACKUP_STEPS: Partial<Record<BackupStep, readonly [from: number, to: number]>> = {
    packing: [0, 0.5],
    saving: [0.5, 1],
    downloading: [0, 1],
};

/** Backup work for a block, which fills as far as the backup has come. */
async function showingBackupProgress<T>(server: Server, run: BlockRunContext, work: () => Promise<T>): Promise<T> {
    let shown = 0;
    const unwatch = backupApi.onProgress(PANEL_ID, (change) => {
        if (change.target !== server.id || !change.progress) return;
        const share = BACKUP_STEPS[change.progress.step];
        const done = backupProgressFraction(change.progress);
        if (!share || done === null) return;
        const whole = share[0] + (share[1] - share[0]) * done;
        if (whole <= shown) return;
        shown = whole;
        run.progress(whole);
    });
    try {
        return await work();
    } finally {
        unwatch();
    }
}

/** The backup a block was given, as one this server has. */
function backupId(backup: unknown): string {
    const id = (backup as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !id) throw new Error("Give a backup of this server");
    return id;
}

/** What every server has, whatever its game. */
export function sharedBlocks(ctx: Server): BlockSet {
    return {
        values: [
            {
                id: "server-status",
                name: "Server Status",
                category: "Server",
                icon: "dns",
                description: "offline, starting, online, stopping or restarting",
                type: "text",
                changes: true,
                read: () => ctx.state.serverStatus,
            },
            {
                id: "player-count",
                name: "Player Count",
                category: "Players",
                icon: "tag",
                type: "number",
                changes: true,
                read: () => ctx.state.onlinePlayers.length,
            },
            {
                id: "online-players",
                name: "Online Players",
                category: "Players",
                icon: "group",
                type: "list<player>",
                changes: true,
                read: () => [...ctx.state.onlinePlayers],
            },
            {
                id: "backups",
                name: "Backups",
                category: "Backups",
                icon: "backup",
                description: "The server's backups, newest first",
                type: "list<backup>",
                read: () => backupApi.list(PANEL_ID, { target: ctx.id }),
            },
            {
                id: "log-files",
                name: "Log Files",
                category: "Logs",
                icon: "description",
                description: "The server's log files, newest first",
                type: "list<log-file>",
                read: async () => (await listLogFiles(ctx)).map((file) => ({ name: file.name, size: file.size, modified: file.mtimeMs })),
            },
            {
                id: "log",
                name: "Log",
                category: "Logs",
                icon: "article",
                description: "What a log file says: the end of a long one, all of an archived one",
                text: "Log {file}",
                inputs: { file: { type: "text", name: "Log File" } },
                type: "text",
                read: async ({ file }: { file: string }) => (await readLogFile(ctx, file)).content,
            },
            {
                id: "console-output",
                name: "Console Output",
                category: "Logs",
                icon: "terminal",
                description: "The last lines the server's console showed, oldest first",
                text: "last {lines} lines of the console",
                inputs: { lines: { type: "number", name: "Lines", integer: true, min: 1, max: MAX_BUFFERED_ENTRIES, default: 50 } },
                type: "text",
                read: ({ lines }: { lines: number }) =>
                    ctx.state.serverEntries
                        .slice(-lines)
                        .map((entry) => (typeof entry.content === "string" ? entry.content : ""))
                        .join("\n"),
            },
            needsCall(ctx, "readAutomation", {
                id: "automation",
                name: "Automation",
                category: "Automation",
                icon: "autorenew",
                description: "Whether the server restarts after a crash, the hour it restarts each day, and whether it updates itself",
                type: "automation",
                read: () => automationValue(ctx),
            }),
        ],
        commands: [
            {
                id: "start-server",
                name: "Start the Server",
                category: "Server",
                icon: "power",
                description: "Launches the server; done once it is online, and fails when it stops before that",
                run: (_inputs, run) => startFromBlocks(ctx, run.signal),
            },
            {
                id: "stop-server",
                name: "Stop the Server",
                category: "Server",
                icon: "stop",
                description: "Saves and stops the server; done once it is offline",
                run: () => stopFromBlocks(ctx),
            },
            {
                id: "restart-server",
                name: "Restart the Server",
                category: "Server",
                icon: "restart_alt",
                description: "Stops the running server and starts it again",
                run: () => restartFromBlocks(ctx),
            },
            {
                id: "save-world",
                name: "Save the World",
                category: "Server",
                icon: "save",
                description: "Writes the running world to disk, once the server confirms it",
                run: () => ctx.game.saveWorld(),
            },
            {
                id: "run-command",
                name: "Run Command",
                category: "Server",
                icon: "terminal",
                description: "Runs a console command on the server",
                text: "Run {command}",
                inputs: { command: { type: "text", name: "Command" } },
                run: ({ command }: { command: string }) => sendServerCommand(ctx, command),
            },
            {
                id: "say",
                name: "Say",
                category: "Chat",
                icon: "chat",
                description: "Says a message to everyone in the game",
                text: "Say {message}",
                inputs: { message: { type: "text", name: "Message", maxLength: 500 } },
                run: async ({ message }: { message: string }) => {
                    await sayInChat(ctx, message);
                },
            },
            {
                id: "back-up",
                name: "Back Up the Server",
                category: "Backups",
                icon: "backup",
                description: "Backs the server up to where its backups go",
                text: "Back up the server as {name}",
                inputs: { name: { type: "text", name: "Name", optional: true, maxLength: 128 } },
                output: "backup",
                run: ({ name }: { name?: string }, run) => showingBackupProgress(ctx, run, () => backUp(ctx, name?.trim() || BLOCKS_BACKUP_LABEL, run.signal)),
            },
            {
                id: "restore-backup",
                name: "Restore Backup",
                category: "Backups",
                icon: "settings_backup_restore",
                description: "Puts the server's files and settings back as they were in one of its backups. A running server is stopped for it",
                text: "Restore {backup}",
                inputs: { backup: { type: "backup", name: "Backup" } },
                output: "backup",
                run: async ({ backup }: { backup: unknown }, run) => {
                    const restored = await showingBackupProgress(ctx, run, () => restoreBackup(ctx, backupId(backup)));
                    // its flow stopped meanwhile: no one is waiting for it, so the console says why it went on
                    if (run.signal.aborted) ctx.console.say("info", "[Paperboard] The restore finished after its flow stopped. A restore is never stopped halfway.");
                    return restored;
                },
            },
            {
                id: "delete-backup",
                name: "Delete Backup",
                category: "Backups",
                icon: "delete",
                description: "Deletes one of the server's backups from where its backups go. It can't be brought back",
                text: "Delete {backup}",
                inputs: { backup: { type: "backup", name: "Backup" } },
                run: async ({ backup }: { backup: unknown }) => {
                    await backupApi.delete(PANEL_ID, backupId(backup), { target: ctx.id });
                },
            },
            needsCall(ctx, "writeAutomation", {
                id: "set-restart-after-crash",
                name: "Set Restart After a Crash",
                category: "Automation",
                icon: "restart_alt",
                description: "Whether the server starts again on its own after it crashes",
                text: "{restart} after a crash",
                inputs: {
                    restart: {
                        type: "boolean",
                        name: "Restart After a Crash",
                        choices: [{ label: "restart", value: true }, { label: "stay offline", value: false }],
                    },
                },
                run: async ({ restart }: { restart: boolean }) => {
                    await writeAutomation(ctx, { restartAfterCrash: restart }, restartServerInstance);
                },
            }),
            needsCall(ctx, "writeAutomation", {
                id: "set-daily-restart",
                name: "Set Daily Restart",
                category: "Automation",
                icon: "schedule",
                description: "The hour a running server restarts each day, on the computer's clock. Players are warned before it does",
                text: "Restart the server daily {hour}",
                inputs: { hour: { type: "text", name: "Daily Restart", choices: DAILY_RESTART_CHOICES } },
                run: async ({ hour }: { hour: string }) => {
                    await writeAutomation(ctx, { dailyRestart: hour === "never" ? null : hour }, restartServerInstance);
                },
            }),
            needsCall(ctx, "writeAutomation", {
                id: "set-automatic-updates",
                name: "Set Automatic Updates",
                category: "Automation",
                icon: "update",
                description: "Whether the server installs a newer build before each start, restarting a running server for one. Only for games that can update themselves",
                text: "{update} automatically",
                inputs: {
                    update: {
                        type: "boolean",
                        name: "Automatic Updates",
                        choices: [{ label: "update", value: true }, { label: "don't update", value: false }],
                    },
                },
                run: async ({ update }: { update: boolean }) => {
                    if (!automationView(ctx, readAutomation(ctx)).canUpdate) throw new Error("This game can't update itself, so it has no automatic updates");
                    await writeAutomation(ctx, { autoUpdate: update }, restartServerInstance);
                },
            }),
        ],
        events: [
            { id: TRIGGER_IDS.serverStarted, name: "When the Server Starts", category: "Server", icon: "play_arrow", description: "Runs once the server has finished starting" },
            { id: TRIGGER_IDS.serverStopped, name: "When the Server Stops", category: "Server", icon: "stop", description: "Runs when the server's process ends, however it ended" },
            { id: TRIGGER_IDS.serverCrashed, name: "When the Server Crashes", category: "Server", icon: "error", description: "Runs when the server stops without being asked to" },
            {
                id: BACKUP_EVENTS.finished,
                name: "When a Backup Finishes",
                category: "Backups",
                icon: "backup",
                description: "Runs once a backup of the server is saved where its backups go: one made with Back Up Now, Back Up the Server or the routine schedule",
                values: { backup: { type: "backup", name: "Backup" } },
            },
            {
                id: BACKUP_EVENTS.failed,
                name: "When a Backup Fails",
                category: "Backups",
                icon: "error",
                description: "Runs when a backup of the server made with Back Up Now, Back Up the Server or the routine schedule could not be made",
                values: { error: { type: "text", name: "Error" } },
            },
        ],
    };
}

/** What turns a server's routine backups on, changes them and turns them off: the schedule the Backups tab sets. */
export interface RoutineSchedule {
    set(server: Server, given: Partial<BackupScheduleChoice> | null): Promise<BackupSchedule | null>;
}

/** The routine backups as their value reads: how often, how many and when the next is. */
function routineValue(schedule: BackupSchedule) {
    return { "every-hours": schedule.everyHours, keep: schedule.keep, next: Date.parse(schedule.nextRunAt) };
}

/** The server's routine backups, as its Backups tab schedules them. */
export function routineBackupBlocks(ctx: Server, routine: RoutineSchedule): BlockSet {
    return {
        values: [
            {
                id: "routine-backups",
                name: "Routine Backups",
                category: "Backups",
                icon: "event_repeat",
                description: "How often the server backs itself up, how many of those it keeps, and when the next is due; none while it doesn't",
                type: "routine-backups",
                optional: true,
                read: () => (ctx.stored.backupSchedule ? routineValue(ctx.stored.backupSchedule) : null),
            },
        ],
        commands: [
            {
                id: "set-routine-backups",
                name: "Set Routine Backups",
                category: "Backups",
                icon: "event_repeat",
                description: "Backs the server up every so many hours, keeping the newest few of those; the backups someone makes are never deleted. Its backups need somewhere to go first",
                text: "Back up the server every {hours} hours, keeping {keep}",
                inputs: {
                    hours: { type: "number", name: "Hours", choices: ROUTINE_BACKUP_HOURS.map((hours) => ({ label: String(hours), value: hours })) },
                    keep: { type: "number", name: "Keep", integer: true, min: 1, max: MAX_ROUTINE_BACKUPS_KEPT },
                },
                output: "routine-backups",
                run: async ({ hours, keep }: { hours: BackupScheduleChoice["everyHours"]; keep: number }) => {
                    const schedule = await routine.set(ctx, { everyHours: hours, keep });
                    if (!schedule) throw new Error("The routine backups were turned off while they were set");
                    return routineValue(schedule);
                },
            },
            {
                id: "stop-routine-backups",
                name: "Stop Routine Backups",
                category: "Backups",
                icon: "event_busy",
                description: "Stops the server's routine backups. The ones it made are kept",
                run: async () => {
                    await routine.set(ctx, null);
                },
            },
        ],
    };
}

/** For a game that can update itself (Steam games, Factorio): whether a newer build is out, and installing it. */
export function updateBlocks(ctx: Server): BlockSet {
    if (!ctx.game.updateStatus || !ctx.game.installUpdate) return {};
    return {
        values: [
            {
                id: "update",
                name: "Update",
                category: "Server",
                icon: "update",
                description: "The build the server has, the newest one, and whether it's behind",
                type: "update",
                read: async () => {
                    const status = await ctx.game.updateStatus!();
                    return { ...(status.installed === null ? {} : { installed: status.installed }), latest: status.latest, available: status.updateAvailable };
                },
            },
        ],
        commands: [
            {
                id: "update-server",
                name: "Update the Server",
                category: "Server",
                icon: "system_update_alt",
                description: "Installs the newest build of the game, as the Updates tab does, or its first one on a server made from Blocks; the server must be stopped",
                run: (_inputs, run) => ctx.game.installUpdate!(run.signal),
            },
        ],
    };
}

/** How a game keeps its worlds, for one that plays a world it names (Terraria, Factorio). */
export interface WorldShelf {
    list(): Promise<{ name: string; active: boolean; generated: boolean }[]>;
    /** makes a world the one the server starts with */
    play(name: string): Promise<unknown>;
    /** the settings New World asks for (the game's options of the "world" scope), which Create World takes as inputs */
    generation: readonly GameOption[];
    /** what Create World says: {world}, and each setting by its input key (its option id in kebab case) */
    createText: string;
    /** makes a new world the one the server starts with, with New World's settings by option id */
    create(name: string, generation: Record<string, unknown>): Promise<unknown>;
    remove(name: string): Promise<unknown>;
    /** the file a world is kept in, which the Worlds tab downloads */
    file(name: string): Promise<string>;
    /** how the Worlds tab adds a world from a file: where the file lands first, the call that names it, and the one that adds it */
    upload: {
        /** relative to the server folder */
        dir: string;
        extension: string;
        inspect(file: string): Promise<{ suggestedName: string }>;
        add(file: string, name: string): Promise<unknown>;
    };
}

/** An option New World asks for, as a Create World input: its choices, limits and default. */
function generationInput(option: GameOption): BlockInputDefinition {
    const base = { name: option.label, ...(option.description ? { description: option.description } : {}) };
    switch (option.kind) {
        case "select":
            return { ...base, type: "text", choices: option.choices.map(({ label, value }) => ({ label, value })), ...(option.default === undefined ? {} : { default: option.default }) };
        case "text":
            return { ...base, type: "text", ...(option.default ? { default: option.default } : { optional: true }), ...(option.maxLength === undefined ? {} : { maxLength: option.maxLength }) };
        case "boolean":
            return { ...base, type: "boolean", ...(option.default === undefined ? {} : { default: option.default }) };
        case "number":
        case "slider":
            return { ...base, type: "number", min: option.min, max: option.max, ...(option.default === undefined ? {} : { default: option.default }) };
        case "secret":
            throw new Error(`${option.label} is a secret, which New World doesn't ask for`);
    }
}

const inputKey = (id: string) => id.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The world blocks Minecraft has, for a game that keeps its worlds the same way, and a world's file in and out. */
export function worldBlocks(ctx: Server, shelf: WorldShelf, created: string): BlockSet {
    const world = { type: "text", name: "World" } as const;
    const worlds = async () => (await shelf.list()).map(({ name, active, generated }) => ({ name, active, generated }));
    const generation = shelf.generation.map((option) => ({ option, key: inputKey(option.id) }));
    return {
        values: [
            { id: "worlds", name: "Worlds", category: "Worlds", icon: "public", type: "list<world>", read: worlds },
            {
                id: "active-world",
                name: "Active World",
                category: "Worlds",
                icon: "public",
                description: "The name of the world the server starts with; none before it has one",
                type: "text",
                optional: true,
                read: async () => (await worlds()).find((w) => w.active)?.name ?? null,
            },
            {
                id: "world-file",
                name: "World File",
                category: "Worlds",
                icon: "download",
                description: "A world's file, as Worlds downloads it",
                text: "File of world {world}",
                inputs: { world },
                type: "file",
                read: async ({ world }: { world: string }) => {
                    const found = (await worlds()).find((w) => w.name === world);
                    if (!found) throw new Error(`This server has no world named "${world}"`);
                    if (!found.generated) throw new Error(`World "${world}" is made on the server's next start, so it has no file yet`);
                    const file = await shelf.file(world);
                    const { size } = await nodeFs.stat(file);
                    if (size > MAX_BLOCK_FILE_BYTES) throw new Error(`World "${world}" is ${Math.ceil(size / (1024 * 1024))} MB, more than the ${MAX_BLOCK_FILE_BYTES / (1024 * 1024)} MB a block can hand on; download it from Worlds`);
                    const name = nodePath.basename(file);
                    return blockFile(name, mediaTypeOf(name), await nodeFs.readFile(file));
                },
            },
        ],
        commands: [
            {
                id: "switch-world",
                name: "Switch World",
                category: "Worlds",
                icon: "public",
                description: "Makes a world on this server the one it starts with; the server must be stopped",
                text: "Switch to world {world}",
                inputs: { world },
                run: async ({ world }: { world: string }) => {
                    if (!(await worlds()).some((w) => w.name === world)) throw new Error(`This server has no world named "${world}"; Create World makes one`);
                    await shelf.play(world);
                },
            },
            {
                id: "create-world",
                name: "Create World",
                category: "Worlds",
                icon: "add_location_alt",
                description: `Makes a new world the one the server starts with, with the settings New World asks for; ${created}. The server must be stopped`,
                text: shelf.createText,
                inputs: { world, ...Object.fromEntries(generation.map(({ option, key }) => [key, generationInput(option)])) },
                run: async ({ world, ...given }: { world: string } & Record<string, unknown>) => {
                    const settings: Record<string, unknown> = {};
                    // one left out is its option's default; a text one's is empty (a seed left out: a random one)
                    for (const { option, key } of generation) settings[option.id] = given[key] ?? ("default" in option && option.default !== undefined ? option.default : "");
                    await shelf.create(world, settings);
                },
            },
            {
                id: "delete-world",
                name: "Delete World",
                category: "Worlds",
                icon: "delete",
                description: "Moves a world to the trash; the server must be stopped",
                text: "Delete world {world}",
                inputs: { world },
                run: async ({ world }: { world: string }) => {
                    await shelf.remove(world);
                },
            },
            {
                id: "import-world",
                name: "Import World",
                category: "Worlds",
                icon: "upload",
                description: "Adds a world from its file, as Worlds uploads one; without a name it's named as the world names itself",
                text: "Import world {file} as {world}",
                inputs: { file: { type: "file", name: "World File" }, world: { ...world, optional: true } },
                run: async ({ file, world }: { file: BlockFile; world?: string }) => {
                    const upload = `upload-${randomUUID()}${shelf.upload.extension}`;
                    const dir = nodePath.join(await ctx.root(), shelf.upload.dir);
                    try {
                        await nodeFs.mkdir(dir, { recursive: true });
                        await nodeFs.writeFile(nodePath.join(dir, upload), blockFileBytes(file));
                        await shelf.upload.add(upload, world ?? (await shelf.upload.inspect(upload)).suggestedName);
                    } finally {
                        // a call removes the upload once it has read it, but one refused before then
                        // (Factorio's, while the server runs) never does; nothing else sweeps the folder
                        await nodeFs.rm(nodePath.join(dir, upload), { force: true });
                    }
                },
            },
        ],
    };
}

/**
 * Joins, leaves and chat, for a game that tells them apart in its console
 * or its API. A game includes these in its blocks() once it emits them.
 */
export function playerEvents(): BlockEventDefinition[] {
    return [
        {
            id: TRIGGER_IDS.playerJoined,
            name: "When a Player Joins",
            category: "Players",
            icon: "person_add",
            text: "When {player} joins",
            inputs: { player: { type: "player", name: "Player", optional: true } },
            values: { player: { type: "player", name: "Player" } },
            filters: { player: "player" },
        },
        {
            id: TRIGGER_IDS.playerLeft,
            name: "When a Player Leaves",
            category: "Players",
            icon: "logout",
            text: "When {player} leaves",
            inputs: { player: { type: "player", name: "Player", optional: true } },
            values: { player: { type: "player", name: "Player" } },
            filters: { player: "player" },
        },
        {
            id: TRIGGER_IDS.chatMessage,
            name: "When a Player Chats",
            category: "Chat",
            icon: "chat",
            text: "When {player} says {message}",
            inputs: {
                player: { type: "player", name: "Player", optional: true },
                message: { type: "text", name: "Message", optional: true },
            },
            values: {
                player: { type: "player", name: "Player" },
                message: { type: "text", name: "Message" },
            },
            filters: { player: "player", message: "message" },
        },
    ];
}

/** Runs one of the game's calls the way its tab does, so a block is checked as the tab's edit is. */
export async function runGameCall<K extends CallName>(ctx: Server, id: K, input: CallInput<CallsOf<typeof gameServerContract>[K]>, signal?: AbortSignal) {
    const call = (await ctx.game.calls())[id];
    if (!call) throw new Error(`${ctx.definition.name} has no "${id}" call`);
    return call(ctx, input, signal);
}

/** How a game kicks, bans and unbans a player by the name Blocks knows them by, and who it has banned. */
export interface PlayerRoster {
    /** left out by a game whose server can't disconnect a player short of banning them (Valheim) */
    kick?(player: string): Promise<unknown>;
    ban(player: string): Promise<unknown>;
    unban(player: string): Promise<unknown>;
    banned(): Promise<string[]>;
}

/** Kick, ban and unban, and the banned players, for a game whose Players tab has them. */
export function rosterBlocks(roster: PlayerRoster): BlockSet {
    const player = { type: "player", name: "Player" } as const;
    const command = (id: string, name: string, icon: string, description: string, text: string, run: (player: string) => Promise<unknown>): BlockCommandDefinition => ({
        id, name, category: "Players", icon, description, text, inputs: { player }, run: async ({ player }: { player: string }) => void (await run(player)),
    });
    return {
        commands: [
            ...(roster.kick ? [command("kick-player", "Kick Player", "person_remove", "Disconnects a player from the server", "Kick {player}", roster.kick)] : []),
            command("ban-player", "Ban Player", "gavel", "Bans a player from the server, and disconnects them if they're on it", "Ban {player}", roster.ban),
            command("unban-player", "Unban Player", "undo", "Lets a banned player join again", "Unban {player}", roster.unban),
        ],
        values: [
            {
                id: "banned-players",
                name: "Banned Players",
                category: "Players",
                icon: "block",
                description: "The players banned from the server, as the Players tab lists them",
                type: "list<player>",
                read: () => roster.banned(),
            },
        ],
    };
}

/**
 * The one id a game knows a player by, from the players with that name; a
 * name two players share is refused, since a block can't tell them apart.
 */
export function onlyIdNamed<T>(name: string, players: readonly T[], nameOf: (p: T) => string, idOf: (p: T) => string, where: string): string {
    const ids = [...new Set(players.filter((p) => nameOf(p) === name).map(idOf))];
    if (ids.length === 0) throw new Error(`There's no player named ${name} ${where}`);
    if (ids.length > 1) throw new Error(`${ids.length} players are named ${name}; use the Players tab to pick one`);
    return ids[0]!;
}

/** A file's name as one in a folder of the server: its last part, refused when that names no file. */
export function blockFileName(file: BlockFile): string {
    const name = nodePath.basename(file.name.replaceAll("\\", "/"));
    if (!name || name === "." || name === "..") throw new Error(`"${file.name}" isn't a file name`);
    return name;
}

/**
 * Puts a file a block was given where the page's uploads go, under its own
 * name or `as`, and runs the upload call (uploadPlugins, sourcePluginUpload)
 * with that stage. The call checks the file and removes the stage, as it does
 * a page's; one refused before it reads the stage leaves it, so it goes here.
 */
export async function withStagedFile<T>(ctx: Server, file: BlockFile, upload: (stage: string) => Promise<T>, as?: string): Promise<T> {
    const stage = randomUUID();
    const dir = nodePath.join(await ctx.root(), addonStageDir(stage));
    try {
        await nodeFs.mkdir(dir, { recursive: true });
        await nodeFs.writeFile(nodePath.join(dir, as ?? blockFileName(file)), blockFileBytes(file));
        return await upload(stage);
    } catch (err) {
        await nodeFs.rm(dir, { recursive: true, force: true });
        throw err;
    }
}

/** A picture the panel keeps as a data: address (a map, a player's head) as an image a block gives, named `name` and its type's extension. */
export function pictureFile(name: string, dataUrl: string): BlockFile {
    const match = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl);
    if (!match) throw new Error(`The picture of ${name} isn't a base64 data: address of an image`);
    const type = match[1]!;
    const extension = type === "image/svg+xml" ? "svg" : type === "image/jpeg" ? "jpg" : type.slice("image/".length);
    return blockFile(`${name}.${extension}`, type, Buffer.from(match[2]!, "base64"));
}

/** Every set as one: a game's blocks beside the shared ones. */
export function mergeBlocks(...sets: (BlockSet | undefined)[]): BlockSet {
    return {
        commands: sets.flatMap((s) => s?.commands ?? []),
        values: sets.flatMap((s) => s?.values ?? []),
        events: sets.flatMap((s) => s?.events ?? []),
    };
}

// the call each block of needsCall shares its work with, so a set offers only the blocks the server can run now
const NEEDED = new WeakMap<object, CallName>();

/**
 * A block that only works where the game offers the call it shares its
 * work with, such as plugins on a server software that has them. It's
 * offered only there (availableBlocks), and refused if it runs anywhere else.
 */
export function needsCall<T extends BlockCommandDefinition | BlockValueDefinition>(ctx: Server, call: CallName, def: T): T {
    const check = () => {
        assertGameCall(ctx.definition, { settings: ctx.state.gameSettings, software: ctx.state.serverSoftware, version: ctx.state.serverVersion }, call);
    };
    let wrapped: T;
    if ("run" in def) {
        const run = def.run;
        wrapped = { ...def, run: (inputs: unknown, block: unknown) => (check(), run(inputs, block as never)) };
    } else {
        const read = def.read;
        wrapped = { ...def, read: (inputs: unknown, block: unknown) => (check(), read(inputs, block as never)) };
    }
    NEEDED.set(wrapped, call);
    return wrapped;
}

/** The set's blocks the server can run with its software, version and settings now: one whose call it lacks is left out. */
export function availableBlocks(ctx: Server, set: BlockSet): BlockSet {
    const calls = ctx.definition.describe({ settings: ctx.state.gameSettings, software: ctx.state.serverSoftware, version: ctx.state.serverVersion }).calls;
    const can = (def: object) => {
        const call = NEEDED.get(def);
        return call === undefined || calls.includes(call);
    };
    return { ...set, commands: set.commands?.filter(can), values: set.values?.filter(can) };
}

/**
 * Offers a server's blocks to Blocks: the ones it can run now, bound to it.
 * `refresh` offers them again when its software or settings may have
 * changed, replacing what it offered when that's different; one refresh
 * runs at a time, so the last one stands.
 */
export function offerBlocks(server: Server, handle: BlocksProjectHandle, set: BlockSet, ran: () => void): { refresh(): Promise<void> } {
    let offered: string | null = null;
    let queue: Promise<void> = Promise.resolve();
    const refresh = () => {
        const next = queue.then(async () => {
            const now = availableBlocks(server, set);
            const key = JSON.stringify([now.commands?.map((c) => c.id), now.values?.map((v) => v.id)]);
            if (key === offered) return;
            await handle.replace(bindBlocks(server, ran, now));
            offered = key;
        });
        // quiet: a refresh that failed is said by its caller; the next one tries again
        queue = next.catch(() => {});
        return next;
    };
    return { refresh };
}

const live = (server: Server) => {
    if (server.removing) throw new Error("This server was removed or is being removed");
};

/**
 * Runs work as one of the server's operations: refused once
 * it is being removed, and counted while it runs (removal waits for it).
 */
export async function serverOperation<T>(server: Server, work: () => T | Promise<T>): Promise<T> {
    live(server);
    server.activeOperations++;
    try {
        return await work();
    } finally {
        server.activeOperations--;
    }
}

/** Whether the server is installing software or a modpack. */
function installing(state: GameServerState): boolean {
    const running = (stage: string | undefined) => stage !== undefined && stage !== "completed" && stage !== "error";
    return running(state.installProgress?.stage) || running(state.modpackProgress?.stage);
}

/**
 * How far the download of the install or modpack install the server is
 * running has come, from 0 to 1, or null while none is measured. Only the
 * download is measured across the whole install: verifying starts again
 * from 0, and an installer says no percent. Every block that runs one
 * (installing software, an update, a start that updates first) shows it.
 */
export function workProgress(state: GameServerState): number | null {
    const install = state.installProgress;
    if (install?.stage === "downloading") return share(install.percent / 100);
    const pack = state.modpackProgress;
    if (pack?.stage === "downloading" && pack.total > 0) return share(pack.done / pack.total);
    return null;
}

/** A measured share as a progress from 0 to 1, or null when it isn't a number. */
function share(done: number): number | null {
    return Number.isFinite(done) ? Math.min(1, Math.max(0, done)) : null;
}

/**
 * The set as it runs for one server: a command is one of its operations,
 * after which `ran` is told (its pages read again), and a value is refused once it is being removed too.
 * While a command runs, the install it starts is its progress.
 */
export function bindBlocks(server: Server, ran: () => void, set: BlockSet): BlockSet {
    // choices worked out on demand are refused once the server is being removed too
    const inputs = <T extends { inputs?: BlockCommandDefinition["inputs"] }>(def: T): T => {
        if (!def.inputs) return def;
        const bound = Object.fromEntries(
            Object.entries(def.inputs).map(([key, input]) => {
                const choices = input.choices;
                if (typeof choices !== "function") return [key, input];
                return [key, { ...input, choices: (ctx: Parameters<typeof choices>[0], given: Parameters<typeof choices>[1]) => (live(server), choices(ctx, given)) }];
            }),
        );
        return { ...def, inputs: bound };
    };
    return {
        ...set,
        events: set.events?.map(inputs),
        commands: set.commands?.map(inputs).map((command) => ({
            ...command,
            run: async (inputs, ctx) => {
                // an install already going when the command came is someone else's, not this block's
                const unwatch = installing(server.state) ? () => {} : server.watchState(() => {
                    const done = workProgress(server.state);
                    if (done !== null) ctx.progress(done);
                });
                try {
                    return await serverOperation(server, () => command.run(inputs, ctx));
                } finally {
                    unwatch();
                    ran();
                }
            },
        })),
        values: set.values?.map(inputs).map((value) => ({
            ...value,
            read: (inputs, ctx) => {
                live(server);
                return value.read(inputs, ctx);
            },
        })),
    };
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((p, i) => p === b[i]);

/** Tells the Blocks panel which values changed with this state change. */
export function announceChanges(blocks: BlocksProjectHandle | undefined, before: GameServerState, after: GameServerState, serverName: string): void {
    if (!blocks) return;
    const changed: string[] = [];
    if (before.serverStatus !== after.serverStatus) changed.push("server-status");
    if (before.onlinePlayers !== after.onlinePlayers && !sameList(before.onlinePlayers, after.onlinePlayers)) {
        changed.push("online-players");
        if (before.onlinePlayers.length !== after.onlinePlayers.length) changed.push("player-count");
    }
    for (const value of changed) {
        // quiet: a change notice is only a hint; Blocks reads the value itself whenever it runs
        blocks.changed(value).catch((err) => console.error(`[gameserver] ${serverName}: the change to ${value} did not reach Blocks:`, err));
    }
}

// what each trigger the games emit fires in Blocks: the event of the same id, with its values
const EVENT_VALUES: Record<TriggerId, (output: unknown) => Record<string, unknown>> = {
    [TRIGGER_IDS.playerJoined]: (player) => ({ player }),
    [TRIGGER_IDS.playerLeft]: (player) => ({ player }),
    [TRIGGER_IDS.chatMessage]: (chat) => ({ player: (chat as ChatMessage).sender, message: (chat as ChatMessage).content }),
    [TRIGGER_IDS.serverStarted]: () => ({}),
    [TRIGGER_IDS.serverStopped]: () => ({}),
    [TRIGGER_IDS.serverCrashed]: () => ({}),
};

/** An event that didn't reach Blocks, said in the server's console: what depends on it didn't run. */
export type BlocksFailure = (what: string, err: unknown) => void;

/** Fires When a Backup Finishes or When a Backup Fails for how a backup of the server ended. */
export function fireBackupEnded(blocks: BlocksProjectHandle | undefined, ended: { ok: true; backup: BackupRecord } | { ok: false; error: string }, failed: BlocksFailure): void {
    if (!blocks) return;
    const event = ended.ok ? BACKUP_EVENTS.finished : BACKUP_EVENTS.failed;
    blocks.fire(event, ended.ok ? { backup: ended.backup } : { error: ended.error })
        .catch((err) => failed(`${event} did not reach Blocks`, err));
}

/** Fires the Blocks event for a trigger a game emitted. */
export function fireTrigger(blocks: BlocksProjectHandle | undefined, id: string, output: unknown, failed: BlocksFailure): void {
    if (!blocks) return;
    const values = EVENT_VALUES[id as TriggerId];
    if (!values) {
        failed(`${id} did not reach Blocks`, new Error(`the trigger ${id} has no Blocks event`));
        return;
    }
    blocks.fire(id, values(output)).catch((err) => failed(`${id} did not reach Blocks`, err));
}
