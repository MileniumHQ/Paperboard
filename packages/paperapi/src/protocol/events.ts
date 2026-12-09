// The events the daemon pushes: a socket's own streams (a terminal's output,
// a download's progress) and the broadcasts it declared with events:subscribe.
// Events named at run time (a Blocks event, "blocks:<panel>:<entry>") carry
// what the panel that fires them says, and are not declared here.
import type { BackupProgress } from "../backups";
import type { BACKUP_PROGRESS_EVENT, BACKUPS_EVENT, DEVICES_EVENT, PANELS_EVENT, PEERS_EVENT, SHARED_EVENT } from "../channels";
import type { PROBLEMS_EVENT, PanelProblem } from "../problemShape";

export type ProgressStage = "starting" | "checking" | "stopping" | "downloading" | "verifying" | "extracting" | "completed" | "error";

export interface StreamExitedEvent {
    id: string;
    exitCode?: number | null;
}

export interface RegistryChangeEvent {
    type: string;
    panelId?: string;
    entry?: string;
    /** what one registration pass added, on "blocks:registered" */
    entries?: string[];
    project?: unknown;
}

export interface RpcEventPayloads {
    "term:data": { id: string; data: string };
    "term:exit": StreamExitedEvent;
    "term:foreground": { id: string; name: string };
    "term:command": { id: string; command: string; exitCode: number };
    "term:cwd": { id: string; cwd: string };
    "process:data": { id: string; data: string; stream: string };
    "process:exit": StreamExitedEvent;
    progress: {
        downloadId: string;
        stage: ProgressStage;
        percent: number;
        bytesLoaded?: number;
        bytesTotal?: number;
        message?: string;
        target?: string;
    };
    [BACKUP_PROGRESS_EVENT]: {
        panelId: string;
        target: string | null;
        progress: BackupProgress | null;
    };
    /** null for the locations, which are any panel's */
    [BACKUPS_EVENT]: { panelId: string | null; target: string | null };
    [PROBLEMS_EVENT]: {
        panelId: string;
        problems: PanelProblem[];
    };
    /** the computers paired both ways changed */
    [PEERS_EVENT]: Record<string, never>;
    /** the computer's panels, or how they are, may have changed */
    [PANELS_EVENT]: Record<string, never>;
    /** a storage device was plugged in, pulled out or renamed */
    [DEVICES_EVENT]: Record<string, never>;
    /** what a panel shares changed, here or on another computer */
    [SHARED_EVENT]: { panelId: string };
    "blocks:registry-updated": RegistryChangeEvent;
    /** how far a block called with this callId and progress has come, from 0 to 1: sent to its caller only */
    "blocks:progress": { callId: string; progress: number };
}

export type RpcEvent = keyof RpcEventPayloads;
/** What an event's listeners hear: its typed payload, or what the panel that fired it said. */
export type EventPayload<E extends string> = E extends RpcEvent ? RpcEventPayloads[E] : unknown;
/** How far a download, an install or an update is. */
export type ProgressEvent = EventPayload<"progress">;
