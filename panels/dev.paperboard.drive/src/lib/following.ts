// What happens to Drive's files that their stars follow: a move, the trash,
// a put back and a delete for good. Each step is done first, then the stars
// follow what it did, even what it did before it failed partway.
import { outermost } from "./contract";
import type { Drive } from "./drive";
import type { Kept } from "./kept";
import type { Stars } from "./starred";
import { PartlyDone, type Trash } from "./trash";

/** `follow` is given each change to the stars, once what they're on has changed. */
export function following(stars: Stars, follow: (change: Promise<boolean>) => Promise<void>) {
    /** Runs `step`, then `after` with what it did, even when it failed partway. */
    async function then<T>(step: Promise<T[]>, after: (done: readonly T[]) => Promise<boolean>): Promise<T[]> {
        try {
            const done = await step;
            await follow(after(done));
            return done;
        } catch (err) {
            if (err instanceof PartlyDone) await follow(after(err.done as T[]));
            throw err;
        }
    }
    /** Deletes items of a place's trash for good. */
    const removeFromTrash = async (place: string, trash: Trash, ids: readonly string[]) => void (await then(trash.remove(ids).then(() => [...ids]), (gone) => stars.removed(place, gone)));
    return {
        /** What was at `from` is at `to` now. */
        moved: (from: Kept, to: Kept) => follow(stars.moved(from, to)),
        /** Puts files and folders of a place in its trash; their ids there. */
        toTrash: (place: string, on: Drive, paths: readonly string[]) =>
            // the ids line up with the outermost paths: what's inside one goes with it
            then(on.toTrash(paths), (ids) => stars.trashed(place, outermost(paths).map((path, i) => ({ path, id: ids[i]! })))),
        /** Puts items of a place's trash back; where each is now. */
        putBack: (place: string, on: Drive, ids: readonly string[]) => then(on.putBack(ids), (paths) => stars.putBack(place, paths.map((path, i) => ({ id: ids[i]!, path })))),
        removeFromTrash,
        /** Deletes what is past its 30 days from a place's trash. */
        async sweep(place: string, trash: Trash, now = Date.now()) {
            const old = await trash.old(now);
            if (old.length > 0) await removeFromTrash(place, trash, old);
        },
    };
}
export type Following = ReturnType<typeof following>;
