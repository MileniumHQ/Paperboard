// The servers of every paired computer, as one list. Each is asked of, and
// changed on, the computer it is on.
import { createStateSignal } from "@mileniumhq/paperui/headless";
import { createComputed, createMemo, onCleanup, type Accessor } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { ComputerIcon, PanelComputer } from "@mileniumhq/paperapi";
import type { ServersState, ServerSummary } from "../service";
import { panelEverywhere } from "./api";

export type ServersComputer = PanelComputer<ServersState>;

/** A server and the computer it is on. */
export interface PlacedServer extends ServerSummary {
    computer: string;
    computerName: string;
    computerIcon: ComputerIcon;
    /** its computer can't be asked: what is shown of it is what was last seen */
    away: boolean;
}

/** Which server, on which computer (its first, by its id alone, in an address that doesn't say). */
export interface ServerRef {
    server: string;
    computer: string | null;
}

export const refOf = (server: PlacedServer): ServerRef => ({ server: server.id, computer: server.computer });
export const sameRef = (a: ServerRef | null, b: ServerRef | null) => a === b || (a !== null && b !== null && a.server === b.server && a.computer === b.computer);

/** Why a computer can't be asked about its servers, or null when it can (or is about to be). */
export function awayReason(computer: ServersComputer): { title: string; message: string } | null {
    const { name, status, error } = computer;
    switch (status) {
        case "connected":
            return null;
        case "off":
            return { title: `${name} can't be reached`, message: "It may be off or away from this network. Paperboard keeps trying." };
        case "outdated":
            return { title: `${name} has another version of Game Server`, message: "Update Game Server on both computers." };
        case "missing":
            return { title: `${name} doesn't have Game Server`, message: "Add it there to run servers on it." };
        case "connecting":
            return error === undefined ? null : { title: `Couldn't ask ${name}`, message: error };
    }
}

export interface Servers {
    computers: Accessor<readonly ServersComputer[]>;
    /** every computer's servers, this computer's first */
    all: Accessor<readonly PlacedServer[]>;
    /** something is known, or it's known why not */
    loaded: Accessor<boolean>;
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
                away: awayReason(computer) !== null,
            })),
        );
        setPlaced(reconcile(next, { key: "id", merge: true }));
    });
    const all = () => placed;
    return {
        computers: list,
        all,
        loaded: createMemo(() => {
            const [own] = list();
            return own?.state !== undefined || own?.error !== undefined || all().length > 0;
        }),
        find: (ref) => (ref === null ? undefined : all().find((server) => server.id === ref.server && (ref.computer === null || server.computer === ref.computer))),
        computer: (id) => list().find((computer) => computer.id === id),
    };
}
