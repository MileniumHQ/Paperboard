// What is done to files gathered from many places: each place's own at once.
import { showError } from "@mileniumhq/paperui";
import type { Downloads } from "./downloads";
import { trash, what } from "./drops";
import type { Found } from "./FoundView";
import { t } from "./lang";
import type { Undo } from "./undo";

/** The files of each place. */
export function byPlace(some: readonly Found[]): Found[][] {
    const places = new Map<string, Found[]>();
    for (const one of some) {
        const of = places.get(one.place.key);
        if (of) of.push(one);
        else places.set(one.place.key, [one]);
    }
    return [...places.values()];
}

export function downloadFound(downloads: Downloads, chosen: readonly Found[]) {
    for (const some of byPlace(chosen)) void downloads.download(some[0]!.place, some.map(({ entry }) => entry));
}

/** Moves them to the trash; `onGone` hears of each place's that went. */
export async function trashFound(undo: Undo, chosen: readonly Found[], onGone?: (some: readonly Found[]) => void) {
    for (const some of byPlace(chosen)) {
        try {
            const { cannot } = await trash(some[0]!.place, some.map(({ entry }) => entry.path), undo);
            if (cannot !== null) throw new Error(t("found.cannotTrash", { why: cannot }));
            onGone?.(some);
        } catch (err) {
            showError(t("files.deleteFailed", { what: what(some.map(({ entry }) => entry.name)) }), err);
        }
    }
}
