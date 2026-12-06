import type { HomeItem } from "../../../lib/homeLayout";

type Spot = [widgetId: string, size: string, x: number, y: number];

// This computer at a glance: the time, what it's doing, what it's running
// and who it can reach, as one filled block as wide as the window's columns
// (a multiple of four). Wider than sixteen, the sixteen sit in the middle.
const LAYOUTS: Record<number, Spot[]> = {
    4: [
        ["clock", "4x1", 0, 0],
        ["cpu", "2x2", 0, 1],
        ["memory", "2x2", 2, 1],
        ["network", "2x2", 0, 3],
        ["panels", "2x2", 2, 3],
        ["disk", "2x1", 0, 5],
        ["computers", "2x1", 2, 5],
    ],
    8: [
        ["clock", "4x1", 0, 0],
        ["disk", "2x1", 4, 0],
        ["computers", "2x1", 6, 0],
        ["cpu", "2x2", 0, 1],
        ["memory", "2x2", 2, 1],
        ["network", "2x2", 4, 1],
        ["panels", "2x2", 6, 1],
    ],
    12: [
        ["clock", "4x1", 0, 0],
        ["disk", "2x1", 0, 1],
        ["computers", "2x1", 2, 1],
        ["cpu", "2x2", 4, 0],
        ["memory", "2x2", 6, 0],
        ["network", "2x2", 8, 0],
        ["panels", "2x2", 10, 0],
    ],
    16: [
        ["clock", "4x1", 0, 0],
        ["cpu", "2x1", 4, 0],
        ["memory", "2x1", 6, 0],
        ["network", "2x1", 8, 0],
        ["disk", "2x1", 10, 0],
        ["panels", "2x1", 12, 0],
        ["computers", "2x1", 14, 0],
    ],
};

// a short, stable tag of `text` an id can carry
function tag(text: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    return (hash >>> 0).toString(36);
}

/**
 * What a Home that was never arranged shows, filling `across` columns. Each
 * widget keeps its id at every width, so a resize moves it rather than
 * drawing it anew; the ids carry `seed`, the id every computer knows the
 * computer by, so another computer's defaults are never taken for these.
 */
export function defaultHomeItems(computerId: string, across: number, seed: string): HomeItem[] {
    const fits = Math.max(4, Math.min(16, Math.floor(across / 4) * 4));
    return LAYOUTS[fits]!.map(([widgetId, size, x, y]) => ({ id: `default-${widgetId}-${tag(seed)}`, source: "builtin", computerId, widgetId, size, x, y }));
}
