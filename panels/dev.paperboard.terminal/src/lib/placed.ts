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

/**
 * The orders to save for a list in the order `keys` has: each computer keeps
 * its own tabs' order, so a tab moves among its computer's, and only a
 * computer whose order changed is asked. A split's second shell is listed
 * too, and moves with its tab.
 */
export function changedOrders(tabs: readonly PlacedTab[], keys: readonly string[]): { computer: string; tabs: PlacedTab[] }[] {
    const byKey = new Map(tabs.map((tab) => [tab.id, tab]));
    const moved = new Map<string, PlacedTab[]>();
    for (const key of keys) {
        const tab = byKey.get(key);
        if (tab) moved.set(tab.computer, [...(moved.get(tab.computer) ?? []), tab]);
    }
    return [...moved]
        .map(([computer, order]) => ({ computer, tabs: order }))
        .filter(({ computer, tabs: order }) => {
            const now = tabs.filter((tab) => tab.computer === computer);
            return order.length === now.length && order.some((tab, i) => tab.id !== now[i].id);
        });
}
