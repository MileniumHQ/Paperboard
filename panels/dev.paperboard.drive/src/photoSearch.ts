// The photo search: names and dates pick photos out, and the words left over
// are looked for in file names and, once photos are recognized, in what they
// show. Each computer scores its own photos by the same model, so they go in
// one list.
import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { driveOn } from "./client";
import { pageLanguage, type CollectionsHere } from "./collections";
import { t } from "./lang";
import { wallClock } from "./lib/contract";
import { fold } from "./lib/photoDates";
import { readPhotoQuery, suggestions, type QueryOptions } from "./lib/photoQuery";
import { relevant } from "./lib/relevant";
import { photoKey, type PhotoHere } from "./photos";
import { placeKey, type Places } from "./places";
import type { RecognitionHere } from "./recognition";

/** a pause in typing this long has the photos looked through */
const TYPED_MS = 300;
const MOST_SUGGESTIONS = 6;

export type PhotoSearch = ReturnType<typeof createPhotoSearch>;

export function createPhotoSearch(places: Places, timeline: () => readonly PhotoHere[], collections: CollectionsHere, recognition: RecognitionHere) {
    const [query, setQuery] = createSignal("");
    const options = (): QueryOptions => ({ language: pageLanguage(), today: wallClock(Date.now()), named: collections.known() });
    const read = createMemo(() => (query().trim() === "" ? { parts: [], words: "" } : readPhotoQuery(query(), options())));
    const words = createMemo(() => read().words);

    /** The photos every name and date takes in. */
    const among = createMemo((): readonly PhotoHere[] => {
        const { parts } = read();
        if (parts.length === 0) return timeline();
        const keys = parts.map((part) => (part.kind === "named" ? new Set(collections.known().filter(({ id }) => part.ids.includes(id)).flatMap(({ photos }) => photos.map(({ key }) => key))) : null));
        return timeline().filter((photo) =>
            parts.every((part, i) => (part.kind === "named" ? keys[i]!.has(photo.key) : part.matches({ taken: photo.taken, latitude: photo.at?.latitude ?? null }))),
        );
    });

    // ---------------------------------------------------------------- what they show
    const [searching, setSearching] = createSignal(false);
    const [scores, setScores] = createSignal<ReadonlyMap<string, number>>(new Map());
    const [unasked, setUnasked] = createSignal<readonly string[]>([]);
    async function find(asked: string, isOver: () => boolean) {
        const computers = places.reachable();
        const answers = await Promise.allSettled(computers.map((id) => driveOn(id).calls.photosDescribed({ words: asked })));
        if (isOver()) return;
        batch(() => {
            setSearching(false);
            setScores(new Map(answers.flatMap((answer, i) => (answer.status === "fulfilled" ? answer.value.map(({ place, path, score }) => [photoKey(placeKey(computers[i]!, place), path), score] as const) : []))));
            setUnasked(answers.flatMap((answer, i) => (answer.status === "rejected" ? [recognition.failure(computers[i]!, answer.reason)] : [])));
        });
    }
    const wanted = createMemo(() => (recognition.on() ? words() : ""));
    // asked again as a computer comes or goes, or is done with its photos: what was found shows until then
    createEffect(
        on([wanted, recognition.steps], ([asked], before) => {
            if (asked === "") {
                batch(() => {
                    setSearching(false);
                    setScores(new Map());
                    setUnasked([]);
                });
                return;
            }
            if (asked !== before?.[0]) setSearching(true);
            let over = false;
            const timer = setTimeout(() => void find(asked, () => over), TYPED_MS);
            onCleanup(() => {
                over = true;
                clearTimeout(timer);
            });
        }),
    );

    const found = createMemo((): readonly PhotoHere[] => {
        if (words() === "") return among();
        const each = fold(words()).split(/\s+/);
        const named = among().filter(({ path }) => {
            const said = fold(path);
            return each.every((word) => said.includes(word));
        });
        const byName = new Set(named.map(({ key }) => key));
        const by = scores();
        // the best of the photos the names and dates left, not of them all
        const shown = relevant(among().flatMap((photo) => (by.has(photo.key) && !byName.has(photo.key) ? [{ photo, score: by.get(photo.key)! }] : [])));
        return [...named, ...shown.map(({ photo }) => photo)];
    });

    return {
        query,
        setQuery,
        /** something is looked for */
        active: () => query().trim() !== "",
        searching,
        /** by date, or with words to look for, the nearest to them first */
        found,
        byDate: () => words() === "",
        /** the words left over are only looked for in file names, as photos aren't recognized */
        onlyNames: () => words() !== "" && !recognition.on(),
        unasked,
        /** how what's typed could go on; before that, who and where most photos are */
        suggestions: createMemo((): { text: string; icon: string }[] => {
            const icons = new Map(collections.sections().flatMap(({ items }) => items.map(({ id, icon }) => [id, icon] as const)));
            const iconOf = (ids: readonly string[]) => (ids.length === 0 ? "calendar_month" : (icons.get(ids[0]!) ?? (ids[0]!.startsWith("camera:") ? "photo_camera" : "location_on")));
            if (query().trim() !== "") return suggestions(query(), options(), MOST_SUGGESTIONS).map(({ text, ids }) => ({ text, icon: iconOf(ids) }));
            const most = (section: string, count: number) => collections.sections().find(({ id }) => id === section)!.items.filter(({ name }) => name !== "").slice(0, count);
            return [...most("people", 3), ...most("places", 2), ...most("kinds", 1)].map(({ name, icon }) => ({ text: name, icon })).concat({ text: t("photos.lastSummer"), icon: "calendar_month" });
        }),
    };
}
