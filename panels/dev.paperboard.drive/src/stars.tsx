// The files and folders with a star, on every computer: what Starred shows,
// whether a file in any view has one, and the menu item that changes it.
import { createMemo } from "solid-js";
import { PaperContextMenuItem, showError } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { what } from "./drops";
import { t } from "./lang";
import { baseOf, type Starred } from "./lib/contract";
import { placeKey, type PlacedPlace, type Places } from "./places";
import { createReadEverywhere } from "./trash";

export interface StarredHere extends Starred {
    key: string;
    placeKey: string;
}

const keyOf = (place: string, path: string) => `${place}//${path}`;

export type Stars = ReturnType<typeof createStars>;

/** A file or folder to star, and the place it's in. */
export interface Starring {
    place: PlacedPlace;
    path: string;
}

export function createStars(places: Places) {
    const all = createReadEverywhere<StarredHere>(
        places,
        async (computer) =>
            (await driveOn(computer).calls.starred()).map((one) => {
                const at = placeKey(computer, one.place);
                return { ...one, placeKey: at, key: keyOf(at, one.entry.path) };
            }),
        (computer, changed) => {
            const { events, onChanged } = driveOn(computer);
            // a file renamed, moved or deleted takes its star along
            const off = [events.starredChanged(changed), events.changed(changed), onChanged(changed)];
            return () => off.forEach((stop) => stop());
        },
    );
    const keys = createMemo(() => new Set(all.items().map(({ key }) => key)));
    return {
        ...all,
        /** whether these all have a star */
        all: (items: readonly Starring[]) => items.length > 0 && items.every(({ place, path }) => keys().has(keyOf(place.key, path))),
        /** gives them a star, or takes it away: each place's at once */
        async set(items: readonly Starring[], starred: boolean) {
            for (const place of new Set(items.map(({ place }) => place))) {
                const paths = items.filter((item) => item.place === place).map(({ path }) => path);
                try {
                    await driveOn(place.computer).calls.star({ place: place.id, paths, starred });
                } catch (err) {
                    const items = what(paths.map(baseOf));
                    showError(starred ? t("starred.starFailed", { what: items }) : t("starred.unstarFailed", { what: items }), err);
                }
            }
        },
    };
}

/** The menu item that stars what's chosen, or takes their stars away when they all have one. */
export function StarItem(props: { stars: Stars; items: readonly Starring[] }) {
    const starred = () => props.stars.all(props.items);
    return (
        <PaperContextMenuItem icon="star" onClick={() => void props.stars.set(props.items, !starred())}>
            {starred() ? t("starred.remove") : t("starred.add")}
        </PaperContextMenuItem>
    );
}
