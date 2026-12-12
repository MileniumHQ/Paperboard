import type { Server } from "./server";
import { errorMessage } from "@mileniumhq/paperapi";
import type { GameServerState } from "./types";
import { t } from "../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

/** What the server does on its own: restart after a crash, once a day at a set hour, and update itself. */
export interface AutomationSettings {
    restartAfterCrash: boolean;
    /** "HH:00" on the computer's clock, or null for no daily restart */
    dailyRestart: string | null;
    /** install a newer build before each start, and restart a running server for one; games that can update themselves */
    autoUpdate: boolean;
}
export interface AutomationView extends AutomationSettings {
    /** the computer's time zone, which the daily restart hour is on */
    timeZone: string;
    /** whether the game can update itself, so autoUpdate means something */
    canUpdate: boolean;
}

const KEY = "automation";
export const AUTOMATION_DEFAULTS: AutomationSettings = { restartAfterCrash: true, dailyRestart: null, autoUpdate: true };
/** Crashes inside the window that stop the automatic restarts: a server that keeps crashing needs a person. */
export const CRASH_LIMIT = 3;
export const CRASH_WINDOW_MS = 10 * 60_000;
export const CRASH_RESTART_DELAY_MS = 5_000;
/** Minutes before a daily restart that players are told it is coming. */
export const RESTART_WARNINGS = [5, 1] as const;
/** How often a running server asks whether an update is out, and how long players get before it restarts for one. */
export const UPDATE_CHECK_MS = 60 * 60_000;
export const UPDATE_WARNING_MS = 5 * 60_000;
const HOUR = /^([01]\d|2[0-3]):00$/;

export function parseAutomation(raw: unknown): AutomationSettings {
    if (raw === undefined || raw === null) return { ...AUTOMATION_DEFAULTS };
    if (typeof raw !== "object") throw new Error("The saved automation settings are not an object");
    return validateAutomation({ ...AUTOMATION_DEFAULTS, ...(raw as Record<string, unknown>) });
}

export function validateAutomation(input: Record<string, unknown>): AutomationSettings {
    const { restartAfterCrash, dailyRestart, autoUpdate } = input;
    if (typeof restartAfterCrash !== "boolean") throw new Error(t("service.automation.restartAfterCrashBoolean"));
    if (dailyRestart !== null && (typeof dailyRestart !== "string" || !HOUR.test(dailyRestart))) throw new Error(t("service.automation.dailyRestartHour"));
    if (typeof autoUpdate !== "boolean") throw new Error(t("service.automation.autoUpdateBoolean"));
    return { restartAfterCrash, dailyRestart, autoUpdate };
}

/** The server's automation as saved, kept for the timers that read it. */
export function readAutomation(ctx: Server): AutomationSettings {
    const settings = parseAutomation(ctx.settings[KEY]);
    ctx.automation.settings = settings;
    return settings;
}

export function automationView(ctx: Server, settings: AutomationSettings): AutomationView {
    const game = ctx.game;
    return { ...settings, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, canUpdate: Boolean(game.updateStatus && game.installUpdate) };
}

export async function writeAutomation(ctx: Server, patch: Record<string, unknown>, restart: (ctx: Server) => Promise<void>): Promise<AutomationSettings> {
    const next = validateAutomation({ ...readAutomation(ctx), ...patch });
    await ctx.updateSettings({ [KEY]: next });
    ctx.automation.settings = next;
    // a changed setting starts a fresh count: the user is looking at the server
    ctx.automation.crashes = [];
    scheduleDailyRestart(ctx, restart);
    scheduleUpdateChecks(ctx, restart);
    return next;
}

/** Paperboard asked the server to stop, so its exit is not a crash. */
export function markStopRequested(ctx: Server): void { ctx.automation.stopRequested = true; }
/** The stop request never reached the server, which keeps running. */
export function cancelStopRequest(ctx: Server): void { ctx.automation.stopRequested = false; }
/** A start clears what the last run left behind. */
export function markStarting(ctx: Server): void { ctx.automation.stopRequested = false; ctx.automation.crashReported = false; }
/** The game's output said it crashed, as Minecraft's crash report; its exit code may still be 0. */
export function noteCrashReport(ctx: Server): void { ctx.automation.crashReported = true; }

export type ExitKind = { kind: "stopped" } | { kind: "crashed"; whileStarting: boolean };

/** Whether an exit was a stop or a crash: a crash is an exit nobody asked for, with an error code or a crash report. */
export function classifyExit(ctx: Server, exitCode: number | undefined): ExitKind {
    const status = ctx.state.serverStatus;
    const { stopRequested: requested, crashReported } = ctx.automation;
    // an exit settles both: the next run starts clean
    ctx.automation.stopRequested = false;
    ctx.automation.crashReported = false;
    if (requested || status === "offline") return { kind: "stopped" };
    const failed = (exitCode !== undefined && exitCode !== 0) || crashReported;
    if (!failed) return { kind: "stopped" };
    return { kind: "crashed", whileStarting: status === "starting" };
}

/** An exit code as people look it up: Windows crash statuses (0xC0000005) are read in hex, everything else in decimal. */
function describeExitCode(code: number): string {
    return code < 0 || code > 0x7fffffff ? `0x${(code >>> 0).toString(16).toUpperCase()}` : String(code);
}

/**
 * Restarts a server that crashed while running, unless it has crashed
 * CRASH_LIMIT times inside CRASH_WINDOW_MS. A crash while starting never
 * restarts: the next start fails the same way. Says in the console either way.
 */
/** What the console says about a server that ended on its own. */
function crashMessage(exit: { whileStarting: boolean; outOfMemory?: boolean }, exitCode: string | null): string {
    if (exit.outOfMemory) {
        if (exit.whileStarting) return exitCode === null ? t("service.automation.outOfMemoryStarting") : t("service.automation.outOfMemoryStartingCode", { code: exitCode });
        return exitCode === null ? t("service.automation.outOfMemory") : t("service.automation.outOfMemoryCode", { code: exitCode });
    }
    if (exit.whileStarting) return exitCode === null ? t("service.automation.crashedStarting") : t("service.automation.crashedStartingCode", { code: exitCode });
    return exitCode === null ? t("service.automation.crashed") : t("service.automation.crashedCode", { code: exitCode });
}

export function afterCrash(ctx: Server, exit: { whileStarting: boolean; exitCode: number | undefined; outOfMemory?: boolean }, start: (ctx: Server, carry: GameServerState["serverEntries"]) => Promise<void>, now = Date.now()): void {
    const exitCode = exit.exitCode === undefined ? null : describeExitCode(exit.exitCode);
    const say = (type: "error" | "warn" | "info", content: string) => ctx.console.say(type, content);
    say("error", crashMessage(exit, exitCode));
    if (exit.whileStarting) return;
    const settings = ctx.automation.settings ?? AUTOMATION_DEFAULTS;
    if (!settings.restartAfterCrash) return;
    const crashes = [...ctx.automation.crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];
    ctx.automation.crashes = crashes;
    if (crashes.length >= CRASH_LIMIT) {
        say("error", t("service.automation.crashLimit", { count: crashes.length, minutes: CRASH_WINDOW_MS / 60_000 }));
        ctx.automation.crashes = [];
        return;
    }
    say("info", t("service.automation.restartingIn", { seconds: CRASH_RESTART_DELAY_MS / 1000 }));
    if (ctx.automation.crashTimer) clearTimeout(ctx.automation.crashTimer);
    const timer = setTimeout(() => {
        ctx.automation.crashTimer = null;
        if (ctx.state.serverStatus !== "offline") return;
        // the fresh console still says why the server started again
        const when = new Date(now).toLocaleTimeString(currentLanguage(), { hour: "numeric", minute: "2-digit" });
        start(ctx, [{ type: "warn", content: exitCode === null ? t("service.automation.restartedAfterCrash", { when }) : t("service.automation.restartedAfterCrashCode", { when, code: exitCode }) }]).catch((err) => say("error", t("service.automation.restartAfterCrashFailed", { error: errorMessage(err) })));
    }, CRASH_RESTART_DELAY_MS);
    timer.unref?.();
    ctx.automation.crashTimer = timer;
}

/** Milliseconds from `now` to the next "HH:00" on this computer's clock. */
export function msUntilHour(hour: string, now: Date): number {
    const next = new Date(now);
    next.setHours(Number(hour.slice(0, 2)), 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
    return next.getTime() - now.getTime();
}

function cancelDailyRestart(ctx: Server): void {
    for (const timer of ctx.automation.dailyTimers) clearTimeout(timer);
    ctx.automation.dailyTimers = [];
}

/** Drops every pending automatic restart, as when the server is removed. */
export function cancelAutomation(ctx: Server): void {
    cancelDailyRestart(ctx);
    if (ctx.automation.updateTimer) clearTimeout(ctx.automation.updateTimer);
    ctx.automation.updateTimer = null;
    if (ctx.automation.crashTimer) clearTimeout(ctx.automation.crashTimer);
    ctx.automation.crashTimer = null;
}

/**
 * Arms the daily restart: players are warned RESTART_WARNINGS minutes ahead,
 * then a running server restarts. A server that is not running is left alone.
 */
export function scheduleDailyRestart(ctx: Server, restart: (ctx: Server) => Promise<void>, now = new Date()): void {
    cancelDailyRestart(ctx);
    const hour = ctx.automation.settings?.dailyRestart;
    if (!hour) return;
    const due = msUntilHour(hour, now);
    const say = (type: "error" | "info", content: string) => ctx.console.say(type, content);
    const at = (ms: number, work: () => Promise<void>) => {
        if (ms < 0) return;
        const timer = setTimeout(() => {
            ctx.automation.dailyTimers = ctx.automation.dailyTimers.filter((scheduled) => scheduled !== timer);
            void work();
        }, ms);
        timer.unref?.();
        ctx.automation.dailyTimers.push(timer);
    };
    for (const minutes of RESTART_WARNINGS) {
        at(due - minutes * 60_000, async () => {
            const sendChat = ctx.game.sendChat;
            if (ctx.state.serverStatus !== "online" || !sendChat || ctx.state.onlinePlayers.length === 0) return;
            await sendChat(`The server restarts in ${minutes} minute${minutes === 1 ? "" : "s"}.`)
                .catch((err) => say("error", t("service.automation.dailyWarnFailed", { error: errorMessage(err) })));
        });
    }
    at(due, async () => {
        // the next day's restart is armed before this one runs
        scheduleDailyRestart(ctx, restart, new Date(Date.now() + 1000));
        if (ctx.state.serverStatus !== "online") return;
        say("info", t("service.automation.dailyRestart"));
        await restart(ctx).catch((err) => say("error", t("service.automation.dailyRestartFailed", { error: errorMessage(err) })));
    });
}

type Say = (type: "error" | "warn" | "info", content: string) => void;
const consoleSay = (ctx: Server): Say => (type, content) => ctx.console.say(type, content);

/**
 * Before a start, installs a newer build when the game can update itself and
 * the setting is on. A check Steam can't answer is said and the server starts
 * as it is; a failed install fails the start.
 */
export async function updateBeforeStart(ctx: Server): Promise<void> {
    const game = ctx.game;
    if (!game.updateStatus || !game.installUpdate) return;
    const settings = ctx.automation.settings ?? readAutomation(ctx);
    if (!settings.autoUpdate) return;
    const say = consoleSay(ctx);
    let status;
    try {
        status = await game.updateStatus();
    } catch (err) {
        say("error", t("service.automation.updateCheckFailedStarting", { error: errorMessage(err) }));
        return;
    }
    if (!status.updateAvailable) return;
    say("info", t("service.automation.updatingBeforeStart", { build: String(status.latest) }));
    await game.installUpdate();
    say("info", t("service.automation.updatedTo", { build: String(status.latest) }));
}

/**
 * Asks every UPDATE_CHECK_MS whether an update is out for a running server.
 * When one is, an empty server restarts for it at once; players get
 * UPDATE_WARNING_MS of warning first. The restart's start installs it.
 */
export function scheduleUpdateChecks(ctx: Server, restart: (ctx: Server) => Promise<void>, every = UPDATE_CHECK_MS): void {
    if (ctx.automation.updateTimer) clearTimeout(ctx.automation.updateTimer);
    ctx.automation.updateTimer = null;
    const game = ctx.game;
    if (!game.updateStatus || !game.installUpdate || !(ctx.automation.settings ?? AUTOMATION_DEFAULTS).autoUpdate) return;
    const say = consoleSay(ctx);
    const arm = (ms: number, work: () => Promise<void>) => {
        const timer = setTimeout(() => { ctx.automation.updateTimer = null; void work(); }, ms);
        timer.unref?.();
        ctx.automation.updateTimer = timer;
    };
    const restartForUpdate = async () => {
        if (ctx.state.serverStatus !== "online") return scheduleUpdateChecks(ctx, restart, every);
        say("info", t("service.automation.restartingForUpdate"));
        await restart(ctx).catch((err) => say("error", t("service.automation.updateRestartFailed", { error: errorMessage(err) })));
        scheduleUpdateChecks(ctx, restart, every);
    };
    arm(every, async () => {
        if (ctx.state.serverStatus !== "online") return scheduleUpdateChecks(ctx, restart, every);
        let status;
        try {
            status = await game.updateStatus!();
        } catch (err) {
            say("error", t("service.automation.updateCheckFailed", { error: errorMessage(err) }));
            return scheduleUpdateChecks(ctx, restart, every);
        }
        if (!status.updateAvailable) return scheduleUpdateChecks(ctx, restart, every);
        say("info", t("service.automation.buildIsOut", { build: String(status.latest) }));
        if (ctx.state.onlinePlayers.length === 0) return restartForUpdate();
        const minutes = UPDATE_WARNING_MS / 60_000;
        await game.sendChat?.(`An update is out. The server restarts to install it in ${minutes} minute${minutes === 1 ? "" : "s"}.`)
            .catch((err) => say("error", t("service.automation.updateWarnFailed", { error: errorMessage(err) })));
        arm(UPDATE_WARNING_MS, restartForUpdate);
    });
}
