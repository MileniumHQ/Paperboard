// Game Server's blocks for the Blocks panel. Each server is
// a Blocks project of its own; what every game shares is here, and a game
// adds its own through its service's blocks().
import type { Server } from "./server";
import type { BlockCommandDefinition, BlockEventDefinition, BlockInputDefinition, BlockRunContext, BlockSet, BlockTypeDefinition, BlockValueDefinition, BlocksProjectHandle } from "@mileniumhq/paperapi";
import { backupApi, backupProgressFraction, blockFile, mediaTypeOf, writeBlockFile, type BackupRecord, type BackupStep, type BlockFile, type CallInput, type CallsOf } from "@mileniumhq/paperapi";
import { MAX_BUFFERED_ENTRIES, PANEL_ID, type ChatMessage, type GameServerState } from "./types";
import { TRIGGER_IDS, type CallName, type TriggerId, type gameServerContract } from "./contract";
import { assertSetUp, restartServerInstance, sendServerCommand, startServerInstance, stopToOffline } from "./lifecycle";
import { listLogFiles, readLogFile } from "./logs";
import { sayInChat } from "./calls";
import { automationView, readAutomation, writeAutomation } from "./automation";
import { assertGameCall } from "../games";
import type { GameOption } from "../games/types";
import { assertEulaAccepted, eulaType } from "./eula";
import { backUp, restoreBackup } from "./backups";
import { BLOCKS_BACKUP_LABEL, MAX_ROUTINE_BACKUPS_KEPT, ROUTINE_BACKUP_HOURS, type BackupSchedule, type BackupScheduleChoice } from "../backupSchedule";
import { randomUUID } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import * as nodePath from "node:path";
import { addonStageDir } from "../core/addonUpload";
import { t } from "../lang";

/**
 * A player, by the name the server knows them by. The panel's own type.
 * Whether they're online depends on the server asking, so it's per project.
 */
function playerType(onlinePlayers: (server: string) => readonly string[], servers: () => readonly string[]): BlockTypeDefinition<string> {
    return {
        id: "player",
        name: t("blocks.player"),
        icon: "person",
        base: "text",
        // who's online: on the block's server, or on any; someone offline is typed in a text block
        choices: ({ project }) => [...new Set(project ? onlinePlayers(project) : servers().flatMap((s) => onlinePlayers(s)))].map((name) => ({ label: name, value: name })),
        fields: {
            online: {
                type: "boolean",
                name: t("blocks.types.player.isOnline"),
                description: t("blocks.types.player.isOnlineDescription"),
                perProject: true,
                resolve: (name, { project }) => onlinePlayers(project!).includes(name),
            },
        },
    };
}

// A backup is its record as Paperboard keeps it, passed as it is.
function backupType(): BlockTypeDefinition<BackupRecord> {
    return {
        id: "backup",
        name: t("blocks.backup"),
        icon: "backup",
        base: "object",
        fields: {
            id: { type: "text", name: t("blocks.types.backup.id") },
            name: { type: "text", name: t("common.name"), description: t("blocks.types.backup.nameDescription"), optional: true, resolve: (record) => record.label ?? null },
            created: { type: "timestamp", name: t("blocks.types.backup.created"), resolve: (record) => Date.parse(record.createdAt) },
            size: { type: "number", name: t("blocks.sizeBytes") },
        },
    };
}

const BACKUP_EVENTS = { finished: "backup-finished", failed: "backup-failed" } as const;

function logFileType(): BlockTypeDefinition {
    return {
        id: "log-file",
        name: t("blocks.types.logFile.name"),
        icon: "description",
        base: "object",
        fields: {
            name: { type: "text", name: t("common.name") },
            size: { type: "number", name: t("blocks.sizeBytes") },
            modified: { type: "timestamp", name: t("blocks.types.logFile.modified") },
        },
    };
}

function automationType(): BlockTypeDefinition {
    return {
        id: "automation",
        name: t("blocks.types.automation.name"),
        icon: "autorenew",
        description: t("blocks.types.automation.description"),
        base: "object",
        fields: {
            "restart-after-crash": { type: "boolean", name: t("blocks.types.automation.restartAfterCrash") },
            "daily-restart": { type: "text", name: t("blocks.types.automation.dailyRestart"), description: t("blocks.types.automation.dailyRestartDescription"), optional: true },
            "automatic-updates": { type: "boolean", name: t("blocks.types.automation.automaticUpdates"), description: t("blocks.types.automation.automaticUpdatesDescription") },
            "time-zone": { type: "text", name: t("blocks.types.automation.timeZone"), description: t("blocks.types.automation.timeZoneDescription") },
        },
    };
}

function routineBackupsType(): BlockTypeDefinition {
    return {
        id: "routine-backups",
        name: t("blocks.types.routineBackups.name"),
        icon: "event_repeat",
        description: t("blocks.types.routineBackups.description"),
        base: "object",
        fields: {
            "every-hours": { type: "number", name: t("blocks.types.routineBackups.everyHours") },
            keep: { type: "number", name: t("blocks.types.routineBackups.keep") },
            next: { type: "timestamp", name: t("blocks.types.routineBackups.next"), description: t("blocks.types.routineBackups.nextDescription") },
        },
    };
}

function updateType(): BlockTypeDefinition {
    return {
        id: "update",
        name: t("blocks.types.update.name"),
        icon: "update",
        description: t("blocks.types.update.description"),
        base: "object",
        fields: {
            installed: { type: "text", name: t("blocks.types.update.installed"), description: t("blocks.types.update.installedDescription"), optional: true },
            latest: { type: "text", name: t("blocks.types.update.latest"), description: t("blocks.types.update.latestDescription") },
            available: { type: "boolean", name: t("blocks.types.update.available"), description: t("blocks.types.update.availableDescription") },
        },
    };
}

function worldType(): BlockTypeDefinition {
    return {
        id: "world",
        name: t("blocks.types.world.name"),
        icon: "public",
        base: "object",
        fields: {
            name: { type: "text", name: t("common.name") },
            active: { type: "boolean", name: t("blocks.types.world.active"), description: t("blocks.types.world.activeDescription") },
            generated: { type: "boolean", name: t("blocks.types.world.generated"), description: t("blocks.types.world.generatedDescription") },
            nether: { type: "boolean", name: t("blocks.types.world.nether"), description: t("blocks.types.world.netherDescription"), optional: true },
            end: { type: "boolean", name: t("blocks.types.world.end"), description: t("blocks.types.world.endDescription"), optional: true },
        },
    };
}

/** The types every game's blocks use, reading who's online on each server. A game adds its own through blockTypes(). */
export function sharedTypes(onlinePlayers: (server: string) => readonly string[], servers: () => readonly string[]): BlockTypeDefinition[] {
    return [playerType(onlinePlayers, servers), backupType(), logFileType(), automationType(), routineBackupsType(), updateType(), worldType(), eulaType()];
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

function dailyRestartChoices() {
    return [
        { label: t("blocks.dailyRestart.never"), value: "never" },
        ...Array.from({ length: 24 }, (_, hour) => {
            const at = `${String(hour).padStart(2, "0")}:00`;
            return { label: t("blocks.dailyRestart.at", { time: at }), value: at };
        }),
    ];
}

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
            else if (status === "offline") end(() => reject(new Error(t("blocks.errors.stoppedBeforeOnline", { server: ctx.name }))));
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
    if (ctx.state.serverStatus === "restarting") throw new Error(t("blocks.errors.restartingStop"));
    await stopToOffline(ctx, "the server");
}

/** Restarts a server that is online, as Restart the Server does. */
export async function restartFromBlocks(ctx: Server): Promise<void> {
    if (ctx.state.serverStatus !== "online") throw new Error(t("blocks.errors.notOnlineRestart"));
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
    if (typeof id !== "string" || !id) throw new Error(t("blocks.errors.giveBackup"));
    return id;
}

/** What every server has, whatever its game. */
export function sharedBlocks(ctx: Server): BlockSet {
    return {
        values: [
            {
                id: "server-status",
                name: t("blocks.sharedValues.serverStatus.name"),
                category: t("blocks.categories.server"),
                icon: "dns",
                description: t("blocks.sharedValues.serverStatus.description"),
                type: "text",
                changes: true,
                read: () => ctx.state.serverStatus,
            },
            {
                id: "player-count",
                name: t("blocks.sharedValues.playerCount"),
                category: t("blocks.categories.players"),
                icon: "tag",
                type: "number",
                changes: true,
                read: () => ctx.state.onlinePlayers.length,
            },
            {
                id: "online-players",
                name: t("blocks.sharedValues.onlinePlayers"),
                category: t("blocks.categories.players"),
                icon: "group",
                type: "list<player>",
                changes: true,
                read: () => [...ctx.state.onlinePlayers],
            },
            {
                id: "backups",
                name: t("blocks.sharedValues.backups.name"),
                category: t("blocks.categories.backups"),
                icon: "backup",
                description: t("blocks.sharedValues.backups.description"),
                type: "list<backup>",
                read: () => backupApi.list(PANEL_ID, { target: ctx.id }),
            },
            {
                id: "log-files",
                name: t("blocks.sharedValues.logFiles.name"),
                category: t("blocks.categories.logs"),
                icon: "description",
                description: t("blocks.sharedValues.logFiles.description"),
                type: "list<log-file>",
                read: async () => (await listLogFiles(ctx)).map((file) => ({ name: file.name, size: file.size, modified: file.mtimeMs })),
            },
            {
                id: "log",
                name: t("blocks.sharedValues.log.name"),
                category: t("blocks.categories.logs"),
                icon: "article",
                description: t("blocks.sharedValues.log.description"),
                text: t("blocks.sharedValues.log.text"),
                inputs: { file: { type: "text", name: t("blocks.sharedValues.log.file") } },
                type: "text",
                read: async ({ file }: { file: string }) => (await readLogFile(ctx, file)).content,
            },
            {
                id: "console-output",
                name: t("blocks.sharedValues.consoleOutput.name"),
                category: t("blocks.categories.logs"),
                icon: "terminal",
                description: t("blocks.sharedValues.consoleOutput.description"),
                text: t("blocks.sharedValues.consoleOutput.text"),
                inputs: { lines: { type: "number", name: t("blocks.sharedValues.consoleOutput.lines"), integer: true, min: 1, max: MAX_BUFFERED_ENTRIES, default: 50 } },
                type: "text",
                read: ({ lines }: { lines: number }) =>
                    ctx.state.serverEntries
                        .slice(-lines)
                        .map((entry) => (typeof entry.content === "string" ? entry.content : ""))
                        .join("\n"),
            },
            needsCall(ctx, "readAutomation", {
                id: "automation",
                name: t("blocks.types.automation.name"),
                category: t("blocks.categories.automation"),
                icon: "autorenew",
                description: t("blocks.sharedValues.automation.description"),
                type: "automation",
                read: () => automationValue(ctx),
            }),
        ],
        commands: [
            {
                id: "start-server",
                name: t("blocks.commands.start.name"),
                category: t("blocks.categories.server"),
                icon: "power",
                description: t("blocks.commands.start.description"),
                run: (_inputs, run) => startFromBlocks(ctx, run.signal),
            },
            {
                id: "stop-server",
                name: t("blocks.commands.stop.name"),
                category: t("blocks.categories.server"),
                icon: "stop",
                description: t("blocks.commands.stop.description"),
                run: () => stopFromBlocks(ctx),
            },
            {
                id: "restart-server",
                name: t("blocks.commands.restart.name"),
                category: t("blocks.categories.server"),
                icon: "restart_alt",
                description: t("blocks.commands.restart.description"),
                run: () => restartFromBlocks(ctx),
            },
            {
                id: "save-world",
                name: t("blocks.commands.saveWorld.name"),
                category: t("blocks.categories.server"),
                icon: "save",
                description: t("blocks.commands.saveWorld.description"),
                run: () => ctx.game.saveWorld(),
            },
            {
                id: "run-command",
                name: t("blocks.commands.runCommand.name"),
                category: t("blocks.categories.server"),
                icon: "terminal",
                description: t("blocks.commands.runCommand.description"),
                text: t("blocks.commands.runCommand.text"),
                inputs: { command: { type: "text", name: t("blocks.commands.runCommand.command") } },
                run: ({ command }: { command: string }) => sendServerCommand(ctx, command),
            },
            {
                id: "say",
                name: t("blocks.commands.say.name"),
                category: t("blocks.categories.chat"),
                icon: "chat",
                description: t("blocks.commands.say.description"),
                text: t("blocks.commands.say.text"),
                inputs: { message: { type: "text", name: t("blocks.message"), maxLength: 500 } },
                run: async ({ message }: { message: string }) => {
                    await sayInChat(ctx, message);
                },
            },
            {
                id: "back-up",
                name: t("blocks.commands.backUp.name"),
                category: t("blocks.categories.backups"),
                icon: "backup",
                description: t("blocks.commands.backUp.description"),
                text: t("blocks.commands.backUp.text"),
                inputs: { name: { type: "text", name: t("blocks.commands.backUp.backupName"), optional: true, maxLength: 128 } },
                output: "backup",
                run: ({ name }: { name?: string }, run) => showingBackupProgress(ctx, run, () => backUp(ctx, name?.trim() || BLOCKS_BACKUP_LABEL, run.signal)),
            },
            {
                id: "restore-backup",
                name: t("blocks.commands.restoreBackup.name"),
                category: t("blocks.categories.backups"),
                icon: "settings_backup_restore",
                description: t("blocks.commands.restoreBackup.description"),
                text: t("blocks.commands.restoreBackup.text"),
                dangerous: true,
                inputs: { backup: { type: "backup", name: t("blocks.backup") } },
                output: "backup",
                run: async ({ backup }: { backup: unknown }, run) => {
                    const restored = await showingBackupProgress(ctx, run, () => restoreBackup(ctx, backupId(backup)));
                    // its flow stopped meanwhile: no one is waiting for it, so the console says why it went on
                    if (run.signal.aborted) ctx.console.say("info", t("blocks.commands.restoreBackup.finishedAfterStop"));
                    return restored;
                },
            },
            {
                id: "delete-backup",
                name: t("blocks.commands.deleteBackup.name"),
                category: t("blocks.categories.backups"),
                icon: "delete",
                description: t("blocks.commands.deleteBackup.description"),
                text: t("blocks.commands.deleteBackup.text"),
                dangerous: true,
                inputs: { backup: { type: "backup", name: t("blocks.backup") } },
                run: async ({ backup }: { backup: unknown }) => {
                    await backupApi.delete(PANEL_ID, backupId(backup), { target: ctx.id });
                },
            },
            needsCall(ctx, "writeAutomation", {
                id: "set-restart-after-crash",
                name: t("blocks.commands.setRestartAfterCrash.name"),
                category: t("blocks.categories.automation"),
                icon: "restart_alt",
                description: t("blocks.commands.setRestartAfterCrash.description"),
                text: t("blocks.commands.setRestartAfterCrash.text"),
                inputs: {
                    restart: {
                        type: "boolean",
                        name: t("blocks.types.automation.restartAfterCrash"),
                        choices: [{ label: t("blocks.commands.setRestartAfterCrash.restart"), value: true }, { label: t("blocks.commands.setRestartAfterCrash.stayOffline"), value: false }],
                    },
                },
                run: async ({ restart }: { restart: boolean }) => {
                    await writeAutomation(ctx, { restartAfterCrash: restart }, restartServerInstance);
                },
            }),
            needsCall(ctx, "writeAutomation", {
                id: "set-daily-restart",
                name: t("blocks.commands.setDailyRestart.name"),
                category: t("blocks.categories.automation"),
                icon: "schedule",
                description: t("blocks.commands.setDailyRestart.description"),
                text: t("blocks.commands.setDailyRestart.text"),
                inputs: { hour: { type: "text", name: t("blocks.types.automation.dailyRestart"), choices: dailyRestartChoices() } },
                run: async ({ hour }: { hour: string }) => {
                    await writeAutomation(ctx, { dailyRestart: hour === "never" ? null : hour }, restartServerInstance);
                },
            }),
            needsCall(ctx, "writeAutomation", {
                id: "set-automatic-updates",
                name: t("blocks.commands.setAutomaticUpdates.name"),
                category: t("blocks.categories.automation"),
                icon: "update",
                description: t("blocks.commands.setAutomaticUpdates.description"),
                text: t("blocks.commands.setAutomaticUpdates.text"),
                inputs: {
                    update: {
                        type: "boolean",
                        name: t("blocks.types.automation.automaticUpdates"),
                        choices: [{ label: t("blocks.commands.setAutomaticUpdates.update"), value: true }, { label: t("blocks.commands.setAutomaticUpdates.dontUpdate"), value: false }],
                    },
                },
                run: async ({ update }: { update: boolean }) => {
                    if (!automationView(ctx, readAutomation(ctx)).canUpdate) throw new Error(t("blocks.errors.cannotUpdate"));
                    await writeAutomation(ctx, { autoUpdate: update }, restartServerInstance);
                },
            }),
        ],
        events: [
            { id: TRIGGER_IDS.serverStarted, name: t("blocks.events.serverStarts.name"), category: t("blocks.categories.server"), icon: "play_arrow", description: t("blocks.events.serverStarts.description") },
            { id: TRIGGER_IDS.serverStopped, name: t("blocks.events.serverStops.name"), category: t("blocks.categories.server"), icon: "stop", description: t("blocks.events.serverStops.description") },
            { id: TRIGGER_IDS.serverCrashed, name: t("blocks.events.serverCrashes.name"), category: t("blocks.categories.server"), icon: "error", description: t("blocks.events.serverCrashes.description") },
            {
                id: BACKUP_EVENTS.finished,
                name: t("blocks.events.backupFinishes.name"),
                category: t("blocks.categories.backups"),
                icon: "backup",
                description: t("blocks.events.backupFinishes.description"),
                values: { backup: { type: "backup", name: t("blocks.events.backupFinishes.backup") } },
            },
            {
                id: BACKUP_EVENTS.failed,
                name: t("blocks.events.backupFails.name"),
                category: t("blocks.categories.backups"),
                icon: "error",
                description: t("blocks.events.backupFails.description"),
                values: { error: { type: "text", name: t("blocks.events.backupFails.error") } },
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
                name: t("blocks.types.routineBackups.name"),
                category: t("blocks.categories.backups"),
                icon: "event_repeat",
                description: t("blocks.routineBackups.description"),
                type: "routine-backups",
                optional: true,
                read: () => (ctx.stored.backupSchedule ? routineValue(ctx.stored.backupSchedule) : null),
            },
        ],
        commands: [
            {
                id: "set-routine-backups",
                name: t("blocks.routineBackups.set.name"),
                category: t("blocks.categories.backups"),
                icon: "event_repeat",
                description: t("blocks.routineBackups.set.description"),
                text: t("blocks.routineBackups.set.text"),
                inputs: {
                    hours: { type: "number", name: t("blocks.routineBackups.set.hours"), choices: ROUTINE_BACKUP_HOURS.map((hours) => ({ label: String(hours), value: hours })) },
                    keep: { type: "number", name: t("blocks.routineBackups.set.keep"), integer: true, min: 1, max: MAX_ROUTINE_BACKUPS_KEPT },
                },
                output: "routine-backups",
                run: async ({ hours, keep }: { hours: BackupScheduleChoice["everyHours"]; keep: number }) => {
                    const schedule = await routine.set(ctx, { everyHours: hours, keep });
                    if (!schedule) throw new Error(t("blocks.errors.routineTurnedOff"));
                    return routineValue(schedule);
                },
            },
            {
                id: "stop-routine-backups",
                name: t("blocks.routineBackups.stop.name"),
                category: t("blocks.categories.backups"),
                icon: "event_busy",
                description: t("blocks.routineBackups.stop.description"),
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
                name: t("blocks.types.update.name"),
                category: t("blocks.categories.server"),
                icon: "update",
                description: t("blocks.update.status.description"),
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
                name: t("blocks.update.command.name"),
                category: t("blocks.categories.server"),
                icon: "system_update_alt",
                description: t("blocks.update.command.description"),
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
    const world = { type: "text", name: t("blocks.types.world.name") } as const;
    const worlds = async () => (await shelf.list()).map(({ name, active, generated }) => ({ name, active, generated }));
    const generation = shelf.generation.map((option) => ({ option, key: inputKey(option.id) }));
    return {
        values: [
            { id: "worlds", name: t("blocks.worlds.worlds"), category: t("blocks.categories.worlds"), icon: "public", type: "list<world>", read: worlds },
            {
                id: "active-world",
                name: t("blocks.worlds.active.name"),
                category: t("blocks.categories.worlds"),
                icon: "public",
                description: t("blocks.worlds.active.description"),
                type: "text",
                optional: true,
                read: async () => (await worlds()).find((w) => w.active)?.name ?? null,
            },
            {
                id: "world-file",
                name: t("blocks.worlds.file.name"),
                category: t("blocks.categories.worlds"),
                icon: "download",
                description: t("blocks.worlds.file.description"),
                text: t("blocks.worlds.file.text"),
                inputs: { world },
                type: "file",
                read: async ({ world }: { world: string }) => {
                    const found = (await worlds()).find((w) => w.name === world);
                    if (!found) throw new Error(t("blocks.errors.noWorld", { world }));
                    if (!found.generated) throw new Error(t("blocks.errors.worldNotGenerated", { world }));
                    const file = await shelf.file(world);
                    const name = nodePath.basename(file);
                    return blockFile(name, mediaTypeOf(name), { path: file });
                },
            },
        ],
        commands: [
            {
                id: "switch-world",
                name: t("blocks.worlds.switch.name"),
                category: t("blocks.categories.worlds"),
                icon: "public",
                description: t("blocks.worlds.switch.description"),
                text: t("blocks.worlds.switch.text"),
                inputs: { world },
                run: async ({ world }: { world: string }) => {
                    if (!(await worlds()).some((w) => w.name === world)) throw new Error(t("blocks.errors.noWorldCreate", { world }));
                    await shelf.play(world);
                },
            },
            {
                id: "create-world",
                name: t("blocks.worlds.create.name"),
                category: t("blocks.categories.worlds"),
                icon: "add_location_alt",
                description: t("blocks.worlds.create.description", { created }),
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
                name: t("blocks.worlds.delete.name"),
                category: t("blocks.categories.worlds"),
                icon: "delete",
                description: t("blocks.worlds.delete.description"),
                text: t("blocks.worlds.delete.text"),
                inputs: { world },
                run: async ({ world }: { world: string }) => {
                    await shelf.remove(world);
                },
            },
            {
                id: "import-world",
                name: t("blocks.worlds.import.name"),
                category: t("blocks.categories.worlds"),
                icon: "upload",
                description: t("blocks.worlds.import.description"),
                text: t("blocks.worlds.import.text"),
                inputs: { file: { type: "file", name: t("blocks.worlds.import.file") }, world: { ...world, optional: true } },
                run: async ({ file, world }: { file: BlockFile; world?: string }) => {
                    const upload = `upload-${randomUUID()}${shelf.upload.extension}`;
                    const dir = nodePath.join(await ctx.root(), shelf.upload.dir);
                    try {
                        await nodeFs.mkdir(dir, { recursive: true });
                        await writeBlockFile(file, nodePath.join(dir, upload));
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
            name: t("blocks.playerEvents.joins.name"),
            category: t("blocks.categories.players"),
            icon: "person_add",
            text: t("blocks.playerEvents.joins.text"),
            inputs: { player: { type: "player", name: t("blocks.player"), optional: true } },
            values: { player: { type: "player", name: t("blocks.playerEvents.joins.player") } },
            filters: { player: "player" },
        },
        {
            id: TRIGGER_IDS.playerLeft,
            name: t("blocks.playerEvents.leaves.name"),
            category: t("blocks.categories.players"),
            icon: "logout",
            text: t("blocks.playerEvents.leaves.text"),
            inputs: { player: { type: "player", name: t("blocks.player"), optional: true } },
            values: { player: { type: "player", name: t("blocks.playerEvents.leaves.player") } },
            filters: { player: "player" },
        },
        {
            id: TRIGGER_IDS.chatMessage,
            name: t("blocks.playerEvents.chats.name"),
            category: t("blocks.categories.chat"),
            icon: "chat",
            text: t("blocks.playerEvents.chats.text"),
            inputs: {
                player: { type: "player", name: t("blocks.player"), optional: true },
                message: { type: "text", name: t("blocks.message"), optional: true },
            },
            values: {
                player: { type: "player", name: t("blocks.playerEvents.chats.player") },
                message: { type: "text", name: t("blocks.playerEvents.chats.message") },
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
    const player = { type: "player", name: t("blocks.player") } as const;
    const command = (id: string, name: string, icon: string, description: string, text: string, run: (player: string) => Promise<unknown>): BlockCommandDefinition => ({
        id, name, category: t("blocks.categories.players"), icon, description, text, inputs: { player }, run: async ({ player }: { player: string }) => void (await run(player)),
    });
    return {
        commands: [
            ...(roster.kick ? [command("kick-player", t("blocks.roster.kick.name"), "person_remove", t("blocks.roster.kick.description"), t("blocks.roster.kick.text"), roster.kick)] : []),
            command("ban-player", t("blocks.roster.ban.name"), "gavel", t("blocks.roster.ban.description"), t("blocks.roster.ban.text"), roster.ban),
            command("unban-player", t("blocks.roster.unban.name"), "undo", t("blocks.roster.unban.description"), t("blocks.roster.unban.text"), roster.unban),
        ],
        values: [
            {
                id: "banned-players",
                name: t("blocks.roster.banned.name"),
                category: t("blocks.categories.players"),
                icon: "block",
                description: t("blocks.roster.banned.description"),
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
    if (ids.length === 0) throw new Error(t("blocks.errors.noPlayerNamed", { name, where }));
    if (ids.length > 1) throw new Error(t("blocks.errors.playersShareName", { count: ids.length, name }));
    return ids[0]!;
}

/** A file's name as one in a folder of the server: its last part, refused when that names no file. */
export function blockFileName(file: BlockFile): string {
    const name = nodePath.basename(file.name.replaceAll("\\", "/"));
    if (!name || name === "." || name === "..") throw new Error(t("blocks.errors.notFileName", { name: file.name }));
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
        await writeBlockFile(file, nodePath.join(dir, as ?? blockFileName(file)));
        return await upload(stage);
    } catch (err) {
        await nodeFs.rm(dir, { recursive: true, force: true });
        throw err;
    }
}

/** A picture the panel keeps as a data: address (a map, a player's head) as an image a block gives, named `name` and its type's extension. */
export async function pictureFile(name: string, dataUrl: string): Promise<BlockFile> {
    const match = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl);
    if (!match) throw new Error(t("blocks.errors.pictureNotImage", { name }));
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
export function offerBlocks(server: Server, handle: BlocksProjectHandle, set: () => Promise<BlockSet>, ran: () => void): { refresh(): Promise<void> } {
    let offered: string | null = null;
    let queue: Promise<void> = Promise.resolve();
    const refresh = () => {
        const next = queue.then(async () => {
            const now = availableBlocks(server, await set());
            const key = JSON.stringify([now.commands?.map((c) => c.id), now.values?.map((v) => v.id)]);
            if (key === offered) return;
            // the set built just now is offered as is; a language change builds it again
            let built: BlockSet | null = now;
            await handle.replace(async () => {
                const available = built ?? availableBlocks(server, await set());
                built = null;
                return bindBlocks(server, ran, available);
            });
            offered = key;
        });
        // quiet: a refresh that failed is said by its caller; the next one tries again
        queue = next.catch(() => {});
        return next;
    };
    return { refresh };
}

const live = (server: Server) => {
    if (server.removing) throw new Error(t("blocks.errors.serverRemoved"));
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
/** `id` names what failed and never changes; `what` is how it reads */
export type BlocksFailure = (id: string, what: string, err: unknown) => void;

/** Fires When a Backup Finishes or When a Backup Fails for how a backup of the server ended. */
export function fireBackupEnded(blocks: BlocksProjectHandle | undefined, ended: { ok: true; backup: BackupRecord } | { ok: false; error: string }, failed: BlocksFailure): void {
    if (!blocks) return;
    const event = ended.ok ? BACKUP_EVENTS.finished : BACKUP_EVENTS.failed;
    blocks.fire(event, ended.ok ? { backup: ended.backup } : { error: ended.error })
        .catch((err) => failed(`event:${event}`, t("blocks.errors.eventLost", { event }), err));
}

/** Fires the Blocks event for a trigger a game emitted. */
export function fireTrigger(blocks: BlocksProjectHandle | undefined, id: string, output: unknown, failed: BlocksFailure): void {
    if (!blocks) return;
    const values = EVENT_VALUES[id as TriggerId];
    if (!values) {
        failed(`event:${id}`, t("blocks.errors.eventLost", { event: id }), new Error(`the trigger ${id} has no Blocks event`));
        return;
    }
    blocks.fire(id, values(output)).catch((err) => failed(`event:${id}`, t("blocks.errors.eventLost", { event: id }), err));
}
