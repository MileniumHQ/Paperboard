// Where on screen a panel was opened from, left by whatever opened it for the
// panel's loading screen to fly its icon from.
let launch: { key: string; rect: DOMRectReadOnly; at: number } | null = null;

// a launch nothing picked up (the panel was still loaded) is over
const FRESH_MS = 1000;

/** `key` is `computerId::panelId`, or a shell tab's `computerId::tab` */
export function setPanelLaunch(key: string, rect: DOMRectReadOnly): void {
    launch = { key, rect, at: performance.now() };
}

export function takePanelLaunch(key: string): DOMRectReadOnly | undefined {
    const taken = launch;
    if (taken?.key !== key) return undefined;
    launch = null;
    return performance.now() - taken.at < FRESH_MS ? taken.rect : undefined;
}
