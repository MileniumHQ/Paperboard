// The servers of every paired computer, as one list. Each is asked of, and
// changed on, the computer it is on.
import { computerAway } from "@mileniumhq/paperui";
import { createStateSignal } from "@mileniumhq/paperui/headless";
import { createComputed, createMemo, onCleanup, type Accessor } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { ComputerIcon, PanelComputer } from "@mileniumhq/paperapi";
import type { ServersState, ServerSummary } from "../service";
import { panelEverywhere } from "./api";

/** the panel's name, where one is said */
export const PANEL_NAME = "Game Server";

export type ServersComputer = PanelComputer<ServersState>;

/** A server and the computer it is on. */
export interface PlacedServer extends ServerSummary {
    computer: string;
    computerName: string;
    computerIcon: ComputerIcon;
    /** its computer can't be asked: what is shown of it is what was last seen */
    away: boolean;
    /** what is shown of it was last seen, and its computer hasn't said it is so (yet): nothing can be asked of it */
    unconfirmed: boolean;
    /** its computer and its id: a computer restored from another's files has servers of the same ids */
    key: string;
}

/** Which server, on which computer (its first, by its id alone, in an address that doesn't say). */
export interface ServerRef {
    server: string;
    computer: string | null;
}

export const refOf = (server: PlacedServer): ServerRef => ({ server: server.id, computer: server.computer });
export const sameRef = (a: ServerRef | null, b: ServerRef | null) => a === b || (a !== null && b !== null && a.server === b.server && a.computer === b.computer);

export interface Servers {
    computers: Accessor<readonly ServersComputer[]>;
    /** every computer's servers, this computer's first */
    all: Accessor<readonly PlacedServer[]>;
    /** something is known, or it's known why not */
    loaded: Accessor<boolean>;
    /** the paired computers are read: until then this one is all there is */
    paired: Accessor<boolean>;
    find(ref: ServerRef | null): PlacedServer | undefined;
    computer(id: string): ServersComputer | undefined;
}

/** What every computer's service keeps, for the component that owns it. A server that changes keeps its row. */
export function createServers(): Servers {
    const computers = panelEverywhere();
    onCleanup(computers.dispose);
    const [list, setList] = createStateSignal<readonly ServersComputer[]>(computers.computers());
    computers.subscribe((next) => setList(next));
    const [placed, setPlaced] = createStore<PlacedServer[]>([]);
    createComputed(() => {
        const next = list().flatMap((computer) =>
            (computer.state?.serversError ? [] : computer.state?.servers ?? []).map((server) => ({
                ...server,
                // the store's own: it changes its rows in place, and this is everyone's
                state: { ...server.state },
                computer: computer.id,
                computerName: computer.name,
                computerIcon: computer.icon,
                away: computerAway(computer, PANEL_NAME) !== null,
                unconfirmed: computer.stale,
                key: JSON.stringify([computer.id, server.id]),
            })),
        );
        setPlaced(reconcile(next, { key: "key", merge: true }));
    });
    const all = () => placed;
    return {
        computers: list,
        all,
        loaded: createMemo(() => {
            const [own] = list();
            return own?.state !== undefined || own?.error !== undefined || own?.status === "off" || all().length > 0;
        }),
        // this computer has no name until they are
        paired: createMemo(() => list().some((computer) => computer.isThis && computer.name !== "")),
        find: (ref) => (ref === null ? undefined : all().find((server) => server.id === ref.server && (ref.computer === null || server.computer === ref.computer))),
        computer: (id) => list().find((computer) => computer.id === id),
    };
}
