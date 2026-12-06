// The generation the shell gave this document when it challenged it.
// Requests a panel frame sends its shell carry it, so a reply meant for an
// earlier load of the same frame is never taken for this one's.
export interface FrameSession {
    generation: string;
    widget: boolean;
}

let session: FrameSession | null = null;
const listeners = new Set<(session: FrameSession) => void>();

export function setFrameSession(next: FrameSession): void {
    session = next;
    for (const listener of [...listeners]) listener(next);
}

/** Hears each session the shell gives this document, whichever message listener runs first. */
export function onFrameSession(listener: (session: FrameSession) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function currentFrameSession(): FrameSession | null {
    return session;
}
