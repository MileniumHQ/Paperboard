// The tabs of every paired computer, as one list. Each is asked of, and
// changed on, the computer it is on.
import { showError } from "@mileniumhq/paperui";
import { createStateSignal } from "@mileniumhq/paperui/headless";
import { createComputed, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { PanelComputer } from "@mileniumhq/paperapi";
import { sharedTabs, tabsEverywhere } from "../client";
import type { LiveSession, SessionErrors, TerminalState } from "./contract";
import { inOrder, LAST, ORDER, placeOf, placeTabs, sessionKey, type PlacedTab } from "./placed";

export type TabsComputer = PanelComputer<TerminalState>;

/** Why a computer's shells can't be used, or null when they can (or are about to be). */
export function awayReason(computer: TabsComputer): { title: string; message: string } | null {
    const { name, status, error, isThis } = computer;
    switch (status) {
        case "connected":
            return null;
        case "off":
            return isThis
                ? { title: "The terminal service is not answering", message: error ?? "Paperboard keeps trying." }
                : { title: `${name} can't be reached`, message: "It may be off or away from this network. Paperboard keeps trying." };
        case "outdated":
            return { title: `${name} has another version of Terminal`, message: "Update Terminal on both computers." };
        case "missing":
            return { title: `${name} doesn't have Terminal`, message: "Add it there to open shells on it." };
        case "connecting":
            return error === undefined ? null : { title: `Couldn't ask ${name}`, message: error };
    }
}

export interface Places {
    computers: Accessor<readonly TabsComputer[]>;
    /** the computer the page is connected to */
    own: Accessor<TabsComputer>;
    computer(id: string): TabsComputer | undefined;
    connected(id: string): boolean;
    /** every computer's tabs, in the order all of them have */
    tabs: Accessor<PlacedTab[]>;
    /** what each session's shell has said, by key */
    live: Accessor<Record<string, LiveSession>>;
    sessionErrors: Accessor<SessionErrors>;
    /** Puts the tabs in this order on every computer, shown at once; rejects when it wasn't kept. */
    arrange(keys: string[]): Promise<void>;
    /** the tab last shown on any computer, once that's known; null before any was */
    last: Accessor<string | null | undefined>;
    ready(): Promise<void>;
}

/** What every computer's service keeps, for the component that owns it. A tab that changes keeps its row, and its live screen. */
export function createPlaces(): Places {
    const all = tabsEverywhere();
    onCleanup(all.dispose);
    const [computers, setComputers] = createStateSignal<readonly TabsComputer[]>(all.computers());
    all.subscribe((next) => setComputers(next));

    // one field of every computer's state, told only when one of them replaced it
    const field = <K extends keyof TerminalState>(name: K) =>
        createMemo(
            () => computers().map((computer) => ({ id: computer.id, value: computer.state?.[name] })),
            undefined,
            { equals: (a, b) => a.length === b.length && a.every((was, i) => was.id === b[i].id && was.value === b[i].value) },
        );
    const [state, setState] = createStore<{ tabs: PlacedTab[]; live: Record<string, LiveSession>; errors: SessionErrors }>({ tabs: [], live: {}, errors: {} });
    const tabsOf = field("tabs");
    const liveOf = field("live");
    const errorsOf = field("sessionErrors");
    const shared = sharedTabs();
    onCleanup(shared.dispose);
    const orderNow = () => shared.fields.tabOrder.get(ORDER) ?? [];
    const [order, setOrder] = createStateSignal<readonly string[]>(orderNow());
    const [last, setLast] = createSignal<string | null | undefined>(undefined);
    shared.subscribe(() => setOrder(orderNow()));
    // only what it was when the window opened is asked for; the rest is each window's own
    shared.ready().then(
        () => setLast(shared.fields.lastTab.get(LAST) ?? null),
        (err) => {
            setLast(null);
            showError("The tab order couldn't be read", err);
        },
    );
    const placedRecord = <T>(of: readonly { id: string; value: Record<string, T> | undefined }[]): Record<string, T> =>
        Object.fromEntries(of.flatMap(({ id, value }) => Object.entries(value ?? {}).map(([session, said]) => [sessionKey(id, session), said])));
    // copied: the store changes its rows in place, and the mirrored state is everyone's
    createComputed(
        on([tabsOf, order], ([of, names]) => {
            const placed = new Map(of.flatMap(({ id, value }) => placeTabs(id, value ?? [])).map((tab) => [tab.id, tab]));
            const next = inOrder([...placed.keys()], names).map((key) => placed.get(key)!);
            setState("tabs", reconcile(structuredClone(next), { key: "id", merge: false }));
        }),
    );
    createComputed(on(liveOf, (of) => setState("live", reconcile(structuredClone(placedRecord(of)), { merge: false }))));
    createComputed(on(errorsOf, (of) => setState("errors", reconcile(structuredClone(placedRecord(of)), { merge: false }))));

    const computer = (id: string) => computers().find((one) => one.id === id);
    return {
        computers,
        own: () => computers()[0],
        computer,
        connected: (id) => computer(id)?.status === "connected",
        tabs: () => state.tabs,
        live: () => state.live,
        sessionErrors: () => state.errors,
        arrange: (keys) => {
            // a computer that hasn't been heard keeps its tabs' places, after these
            const unheard = new Set(computers().filter((one) => one.state === undefined).map((one) => one.id));
            return shared.fields.tabOrder.set(ORDER, [...keys, ...orderNow().filter((key) => unheard.has(placeOf(key).computer))]);
        },
        last,
        ready: all.ready,
    };
}
