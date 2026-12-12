import { t } from "./lang";
// Routine backups: a backup of a server every so many hours, keeping the
// newest few. Each server keeps its schedule in its own saved entry, beside
// its settings rather than in them, so restoring a backup never changes it.
// The panel's service runs them (service/backups.ts); the Backups tab and
// the service share these rules.

/** how often routine backups may run, in hours */
export const ROUTINE_BACKUP_HOURS = [1, 3, 6, 12, 24, 48, 168] as const;
export type RoutineBackupHours = (typeof ROUTINE_BACKUP_HOURS)[number];
/** the most routine backups a schedule keeps */
export const MAX_ROUTINE_BACKUPS_KEPT = 100;
/** the label routine backups carry, which tells them apart: a backup someone makes can't use it */
export const ROUTINE_BACKUP_LABEL = "Routine backup";

export interface RoutineBackupResult {
    /** ISO time the last routine backup ended */
    at: string;
    ok: boolean;
    /** why it failed; null when it worked */
    message: string | null;
}

export interface BackupSchedule {
    everyHours: RoutineBackupHours;
    /** routine backups beyond the newest this many are deleted; other backups never are */
    keep: number;
    /** ISO time the next one is due */
    nextRunAt: string;
    last: RoutineBackupResult | null;
    /** why the one that's due waits (its location isn't there: a drive that isn't plugged in); it runs once that changes */
    waiting?: string;
}

/** what someone chooses: how often, and how many to keep */
export type BackupScheduleChoice = Pick<BackupSchedule, "everyHours" | "keep">;

export const isRoutineHours = (value: unknown): value is RoutineBackupHours => (ROUTINE_BACKUP_HOURS as readonly unknown[]).includes(value);
const isTime = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));

/** a chosen schedule, checked; throws saying what is wrong */
export function readScheduleChoice(value: unknown): BackupScheduleChoice {
    const raw = value as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("A backup schedule is an object");
    if (!isRoutineHours(raw.everyHours)) throw new Error(t("serversList.backupSchedule.hours", { hours: ROUTINE_BACKUP_HOURS.join(", ") }));
    if (!Number.isInteger(raw.keep) || (raw.keep as number) < 1 || (raw.keep as number) > MAX_ROUTINE_BACKUPS_KEPT)
        throw new Error(t("serversList.backupSchedule.keep", { max: String(MAX_ROUTINE_BACKUPS_KEPT) }));
    return { everyHours: raw.everyHours, keep: raw.keep as number };
}

/** a saved schedule, checked; throws when it is damaged */
export function readBackupSchedule(value: unknown): BackupSchedule {
    const choice = readScheduleChoice(value);
    const raw = value as Record<string, unknown>;
    const last = raw.last as Record<string, unknown> | null;
    if (!isTime(raw.nextRunAt)) throw new Error(t("serversList.backupSchedule.nextDamaged"));
    if (last !== null && (!last || typeof last !== "object" || !isTime(last.at) || typeof last.ok !== "boolean" || (last.message !== null && typeof last.message !== "string")))
        throw new Error(t("serversList.backupSchedule.lastDamaged"));
    if (raw.waiting !== undefined && typeof raw.waiting !== "string") throw new Error(t("serversList.backupSchedule.waitDamaged"));
    return {
        ...choice,
        nextRunAt: raw.nextRunAt as string,
        last: last && { at: last.at as string, ok: last.ok as boolean, message: last.message as string | null },
        ...(raw.waiting === undefined ? {} : { waiting: raw.waiting as string }),
    };
}

/** the label a backup Blocks made without a name carries, so it isn't taken for one made by hand */
export const BLOCKS_BACKUP_LABEL = "Blocks backup";

/** what made a backup the panel labelled itself ("Routine"), or null for a backup someone made and named or left unnamed */
export function backupMaker(label: string | null): string | null {
    if (label === ROUTINE_BACKUP_LABEL) return t("serversList.backupSchedule.routine");
    if (label === BLOCKS_BACKUP_LABEL) return t("serversList.backupSchedule.fromBlocks");
    return null;
}

/** whether a label is the one kept for routine backups */
export const isRoutineLabel = (label: string | null | undefined) => label?.trim().toLowerCase() === ROUTINE_BACKUP_LABEL.toLowerCase();

/** the routine backups beyond the newest `keep`; a backup someone made is never among them */
export function routineBackupsToPrune<T extends { id: string; label: string | null; createdAt: string }>(records: readonly T[], keep: number): T[] {
    return records
        .filter((record) => record.label === ROUTINE_BACKUP_LABEL)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id))
        .slice(keep);
}
