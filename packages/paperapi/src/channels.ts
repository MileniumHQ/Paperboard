// shared protocol names
/** A panel's running backup or restore moved on a step, or ended. */
export const BACKUP_PROGRESS_EVENT = "backup:progress";
/** A panel's backups, or the locations they go to, changed. */
export const BACKUPS_EVENT = "backup:changed";
/** The computers paired both ways changed. */
export const PEERS_EVENT = "peers:changed";
/** The computer's panels, or how they are, may have changed. */
export const PANELS_EVENT = "panels:changed";
/** A storage device was plugged into a computer, pulled out or renamed. */
export const DEVICES_EVENT = "devices:changed";
/** What a panel shares between the paired computers changed. */
export const SHARED_EVENT = "shared:changed";

// collision-free client ids
export function newClientId(prefix: string): string {
    const c = (globalThis as any).crypto;
    if (c?.randomUUID) return `${prefix}-${c.randomUUID()}`;
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
