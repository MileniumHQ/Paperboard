// What the data folder move's window (main/dataDirMover.ts) shows, and what
// it can ask for.

export type DataDirMoveState =
    /** Paperboard still has the old folder open; false before the first look */
    | { stage: "waiting"; open: boolean }
    /** copying: entries copied of `total`, null while they are counted */
    | { stage: "moving"; done: number; total: number | null }
    | { stage: "failed"; error: string }
    /** moved, but something was left in the old folder: `note` says what */
    | { stage: "moved"; note: string };

/** "cancel" while waiting keeps the data where it is; "open" after a failure, or a move that left files behind, starts Paperboard. */
export type DataDirMoveAction = "cancel" | "open";
