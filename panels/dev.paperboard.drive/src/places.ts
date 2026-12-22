// The places of every paired computer, as one list: each computer's own
// drive, then the disks and linked folders of all of them, and what is on
// its way to each. Each is asked of, and changed on, the computer it is on.
import { createComputed, createMemo, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { PaperSymbol, PanelComputer, StateOf } from "@mileniumhq/paperapi";
import { computerAway, type PaperComputerAwayReason } from "@mileniumhq/paperui";
import { createStateSignal } from "@mileniumhq/paperui/headless";
import { driveEverywhere } from "./client";
import { OWN_PLACE, parentOf, type DriveTransfer, type driveContract, type Place, type Protected } from "./lib/contract";

/** the panel's name, where one is said */
export const PANEL_NAME = "Drive";

export type DriveComputer = PanelComputer<StateOf<typeof driveContract>>;

/** A place, and the computer it is on. */
export interface PlacedPlace extends Place {
    /** what it is known by here: its computer and its id */
    key: string;
    computer: string;
    computerName: string;
    computerIcon: PaperSymbol;
    /** what it's called here: each computer's own drive has the computer's name, when there are several */
    title: string;
    /** where label prefix: includes the computer name for linked folders and disks when several computers are paired */
    whereTitle: string;
    /** why its computer can't be asked; null while it can */
    away: PaperComputerAwayReason | null;
}

/** A transfer, and the place it goes to. */
export interface PlacedTransfer extends DriveTransfer {
    computer: string;
    /** the key of the place it goes to */
    placeKey: string;
}

/** A protected folder, and the computer it is on. */
export interface PlacedProtected extends Protected {
    computer: string;
    /** the key of the place it is in */
    placeKey: string;
}

/** The folder a file or folder is in, for people: its computer/place, then each folder down to it. */
export const whereOf = (place: PlacedPlace, path: string) => [place.whereTitle, ...parentOf(path).split("/").filter(Boolean)].join(" › ");

const PLACE_ICONS: Record<Place["kind"], string> = { own: "home_storage", disk: "hard_drive", folder: "folder" };

/** A place's symbol: with several computers, each one's own files wear its computer's. */
export const placeIcon = (place: PlacedPlace, several: boolean): PaperSymbol => (place.kind === "own" && several ? place.computerIcon : PLACE_ICONS[place.kind]);

export const placeKey = (computer: string, place: string) => `${computer}/${place}`;
/** Which place a key names. */
export function placeOf(key: string): { computer: string; place: string } {
    const slash = key.indexOf("/");
    return { computer: key.slice(0, slash), place: key.slice(slash + 1) };
}

/** What a computer says changes all the time; a list of names or ids is new only once it holds others. */
const createList = (list: () => string[]) => createMemo(list, [], { equals: (a, b) => a.length === b.length && a.every((one, i) => one === b[i]) });

export type Places = ReturnType<typeof createPlaces>;

export function createPlaces() {
    const all = driveEverywhere();
    onCleanup(all.dispose);
    const [computers, setComputers] = createStateSignal<readonly DriveComputer[]>(all.computers());
    all.subscribe((next) => setComputers(next));
    // the ones that show: one that doesn't have the panel, or doesn't run it, has nothing here
    const shown = createMemo(() => computers().filter(({ status, isThis }) => isThis || (status !== "missing" && status !== "disabled")));
    const several = createMemo(() => shown().length > 1);

    // reconciled by key, so a place keeps its object, its row and its Browser
    const [state, setState] = createStore<{ places: PlacedPlace[]; transfers: PlacedTransfer[]; protected: PlacedProtected[] }>({ places: [], transfers: [], protected: [] });
    createComputed(() => {
        const places = shown().flatMap((computer): PlacedPlace[] => {
            const away = computerAway(computer, PANEL_NAME);
            const known = computer.state?.places ?? [];
            const own: Place[] = known.length > 0 ? [] : [{ id: OWN_PLACE, kind: "own", name: PANEL_NAME, location: "", available: true }];
            return [...own, ...known]
                // which disks a computer that's away has is anyone's guess
                .filter(({ kind }) => !away || kind !== "disk")
                .map((place) => ({
                    ...place,
                    key: placeKey(computer.id, place.id),
                    computer: computer.id,
                    computerName: computer.name,
                    computerIcon: computer.icon,
                    title: place.kind === "own" && several() ? computer.name : place.name,
                    whereTitle: several() ? (place.kind === "own" ? computer.name : `${computer.name} › ${place.name}`) : place.name,
                    away,
                }));
        });
        const transfers = shown().flatMap((computer) =>
            computer.status === "connected" ? (computer.state?.transfers ?? []).map((transfer) => ({ ...transfer, computer: computer.id, placeKey: placeKey(computer.id, transfer.place) })) : [],
        );
        const folders = shown().flatMap((computer) =>
            computer.status === "connected" ? (computer.state?.protected ?? []).map((one) => ({ ...one, computer: computer.id, placeKey: placeKey(computer.id, one.place) })) : [],
        );
        setState("protected", reconcile(folders, { key: "id", merge: true }));
        setState("places", reconcile(places, { key: "key", merge: true }));
        setState("transfers", reconcile(transfers, { key: "id", merge: true }));
    });

    return {
        computers,
        several,
        all: () => state.places,
        transfers: () => state.transfers,
        protections: () => state.protected,
        /** the protected folder that is exactly this one */
        protectedAt: (key: string, path: string) => state.protected.find((one) => one.placeKey === key && one.path === path),
        /** the nearest protected folder that a folder is, or is in */
        protecting: (key: string, path: string) =>
            state.protected
                .filter((one) => one.placeKey === key && (one.path === "" || one.path === path || path.startsWith(`${one.path}/`)))
                .reduce<PlacedProtected | undefined>((nearest, one) => (nearest && nearest.path.length >= one.path.length ? nearest : one), undefined),
        find: (key: string) => state.places.find((place) => place.key === key),
        /** this computer's id */
        here: createMemo(() => computers().find(({ isThis }) => isThis)?.id ?? null),
        /** the names of the ones that can't be asked now */
        off: createList(() => shown().filter(({ status, isThis }) => !isThis && status !== "connected").map(({ name }) => name)),
        /** the computers that are on, whether or not they run Drive */
        on: createList(() => computers().filter(({ status }) => status !== "off").map(({ id }) => id)),
        /** the computers whose Drive can be asked now, this one first */
        reachable: createList(() => computers().filter(({ status }) => status === "connected").map(({ id }) => id)),
    };
}
