// A tab and the computer it is on. Each computer makes its own ids, so the
// page knows a session by its computer and its id there, in one key.
import type { TerminalSession, TerminalTab } from "./contract";

/** A tab, its sessions' ids as this window's keys, and the computer it is on. */
export interface PlacedTab extends TerminalTab {
    computer: string;
}

/** One session, on one computer. */
export interface SessionPlace {
    computer: string;
    session: string;
}

// a computer's id has no slash in it
export const sessionKey = (computer: string, session: string): string => `${computer}/${session}`;
export function placeOf(key: string): SessionPlace {
    const slash = key.indexOf("/");
    return { computer: key.slice(0, slash), session: key.slice(slash + 1) };
}

const placedSession = (computer: string, session: TerminalSession): TerminalSession => ({ ...session, id: sessionKey(computer, session.id) });

/** A computer's tabs as this window lists them. */
export function placeTabs(computer: string, tabs: readonly TerminalTab[]): PlacedTab[] {
    return tabs.map((tab) => ({
        ...tab,
        ...placedSession(computer, tab),
        ...(tab.split ? { split: { ...tab.split, session: placedSession(computer, tab.split.session) } } : {}),
        computer,
    }));
}

/** The names of the contract's shared values that have one each. */
export const ORDER = "order";
export const LAST = "last";

// a session's id starts with when it was made ("tab_1764512345678_x1y2"); the first tab's doesn't
const madeAt = (key: string): number => Number(/_(\d+)_/.exec(placeOf(key).session)?.[1] ?? 0);

/** `keys` with the shared order's `kept` ones put back, each after the one it follows there. */
export function keepPlaces(keys: readonly string[], order: readonly string[], kept: (key: string) => boolean): string[] {
    const next = [...keys];
    let before: string | undefined;
    for (const key of order) {
        if (!next.includes(key)) {
            if (!kept(key)) continue;
            next.splice(before === undefined ? 0 : next.indexOf(before) + 1, 0, key);
        }
        before = key;
    }
    return next;
}

/** These keys in the shared order; those it doesn't name come after, as they were made. */
export function inOrder(keys: readonly string[], order: readonly string[]): string[] {
    const at = new Map(order.map((key, i) => [key, i]));
    const place = (key: string) => at.get(key) ?? order.length;
    return [...keys].sort((a, b) => place(a) - place(b) || (at.has(a) ? 0 : madeAt(a) - madeAt(b)));
}
