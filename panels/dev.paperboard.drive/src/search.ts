// A search through the places of every computer that can be asked, or
// through one folder: what is found shows as it is.
import { batch, createEffect, createSignal, on, onCleanup } from "solid-js";
import { newClientId } from "@mileniumhq/paperapi";
import { driveOn } from "./client";
import type { Found } from "./FoundView";
import type { PlacedPlace, Places } from "./places";
import { placeKey } from "./places";
import { t } from "./lang";

/** a pause in typing this long begins it */
const TYPED_MS = 200;

export interface SearchScope {
    place: PlacedPlace;
    folder: string;
}

export function createSearch(places: Places, scope: () => SearchScope) {
    const [query, setQuery] = createSignal("");
    const [everywhere, setEverywhere] = createSignal(true);
    const [found, setFound] = createSignal<readonly Found[]>([]);
    const [searching, setSearching] = createSignal(false);
    const [more, setMore] = createSignal(false);
    const gone = (some: readonly Found[]) => setFound((so) => so.filter((one) => !some.includes(one)));
    const [failed, setFailed] = createSignal<readonly string[]>([]);

    async function run(id: string, text: string, computers: readonly string[], within: SearchScope | null, isOver: () => boolean) {
        const answers = await Promise.allSettled(
            computers.map((computer) => driveOn(computer).calls.search({ id, query: text, within: within && { place: within.place.id, folder: within.folder } })),
        );
        if (isOver()) return;
        batch(() => {
            setSearching(false);
            setMore(answers.some((answer) => answer.status === "fulfilled" && answer.value.more));
            setFailed(
                answers.flatMap((answer, i) => {
                    if (answer.status === "fulfilled") return [];
                    const name = places.computers().find(({ id: one }) => one === computers[i])?.name ?? t("common.aComputer");
                    return [t("search.computerFailed", { computer: name, error: answer.reason instanceof Error ? answer.reason.message : String(answer.reason) })];
                }),
            );
        });
    }

    createEffect(
        on(
            () => [query().trim(), everywhere(), everywhere() ? "" : placeKey(scope().place.computer, scope().place.id), everywhere() ? "" : scope().folder] as const,
            ([text, all]) => {
                batch(() => {
                    setFound([]);
                    setMore(false);
                    setFailed([]);
                    setSearching(text !== "");
                });
                if (text === "") return;
                const id = newClientId("search");
                const within = all ? null : { place: scope().place, folder: scope().folder };
                const asked = within ? [within.place.computer] : places.reachable();
                let over = false;
                let begun = false;
                for (const computer of asked) {
                    onCleanup(
                        driveOn(computer).events.found((told) => {
                            const place = told.id === id && !over ? places.find(placeKey(computer, told.place)) : undefined;
                            if (place) setFound((so) => [...so, ...told.entries.map((entry) => ({ place, entry }))]);
                        }),
                    );
                }
                const timer = setTimeout(() => {
                    begun = true;
                    void run(id, text, asked, within, () => over);
                }, TYPED_MS);
                onCleanup(() => {
                    over = true;
                    clearTimeout(timer);
                    if (!begun) return;
                    for (const computer of asked) {
                        // quiet: one that can't be told stops on its own
                        driveOn(computer).calls.searchStop({ id }).catch((err) => console.warn("[drive] a search couldn't be stopped:", err));
                    }
                });
            },
        ),
    );

    return { query, setQuery, everywhere, setEverywhere, found, gone, searching, more, failed, active: () => query().trim() !== "" };
}

export type Search = ReturnType<typeof createSearch>;
