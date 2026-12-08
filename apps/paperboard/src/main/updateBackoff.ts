// Whether Paperboard looks for updates when it starts. It always does, so
// restarting into a new version picks up the panel updates that waited on
// it, unless looking has failed FAILURE_RUNS times in a row: then a launch
// within BACKOFF_MS of the last failure doesn't look again. The 6-hourly
// look and Update everything now always run.
import { readStateFileSync, writeFileAtomicSync } from "daemon/core/storage";

const FAILURE_RUNS = 2;
const BACKOFF_MS = 30 * 60_000;

interface UpdateRunState {
    // when the failure streak reached FAILURE_RUNS, or later failures
    backoffSince?: number;
    consecutiveFailures?: number;
}

function read(file: string): UpdateRunState {
    // corrupt bytes are quarantined beside the file and an unreadable file
    // throws, so the failure streak cannot vanish without a trace
    return readStateFileSync<UpdateRunState>(file, {}, "last_update.json");
}

/** Whether a launch skips its look for updates. Throws when the file can't be read. */
export function inUpdateBackoff(file: string, now = Date.now()): boolean {
    const { backoffSince } = read(file);
    return backoffSince !== undefined && now - backoffSince < BACKOFF_MS;
}

/** Records a finished look for updates with how many of its updates failed. Throws when it can't be saved. */
export function recordUpdateRun(file: string, failures: number, now = Date.now()): void {
    if (failures === 0) {
        writeFileAtomicSync(file, JSON.stringify({ consecutiveFailures: 0 } satisfies UpdateRunState));
        return;
    }
    const state = read(file);
    const streak = (state.consecutiveFailures ?? 0) + 1;
    const next: UpdateRunState = {
        backoffSince: streak >= FAILURE_RUNS ? now : state.backoffSince,
        consecutiveFailures: streak,
    };
    writeFileAtomicSync(file, JSON.stringify(next));
}
