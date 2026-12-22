// What happens to Drive's files that their marks (stars, albums) follow: a
// move, the trash, a put back and a delete for good. Each step is done first,
// then the marks follow what it did, even what it did before it failed partway.
import { outermost } from "./contract";
import type { Drive } from "./drive";
import type { Kept } from "./kept";
import type { Mark, Marks } from "./marks";
import { PartlyDone, type Trash } from "./trash";

/** What each kind of mark does as its file changes. */
export type Followed = Pick<Marks<Mark>, "moved" | "trashed" | "putBack" | "removed" | "deleted">;

export interface Follower {
    marks: Followed;
    /** is given each change to them, once what they're on has changed */
    follow: (change: Promise<boolean>) => Promise<void>;
}

export function following(followers: readonly Follower[]) {
    const each = async (change: (marks: Followed) => Promise<boolean>) => void (await Promise.all(followers.map(({ marks, follow }) => follow(change(marks)))));

    /** Runs `step`, then `after` with what it did, even when it failed partway. */
    async function then<T>(step: Promise<T[]>, after: (marks: Followed, done: readonly T[]) => Promise<boolean>): Promise<T[]> {
        try {
            const done = await step;
            await each((marks) => after(marks, done));
            return done;
        } catch (err) {
            if (err instanceof PartlyDone) await each((marks) => after(marks, err.done as T[]));
            throw err;
        }
    }
    /** Deletes items of a place's trash for good. */
    const removeFromTrash = async (place: string, trash: Trash, ids: readonly string[]) => void (await then(trash.remove(ids).then(() => [...ids]), (marks, gone) => marks.removed(place, gone)));
    return {
        /** What was at `from` is at `to` now. */
        moved: (from: Kept, to: Kept) => each((marks) => marks.moved(from, to)),
        /** These were deleted for good, without going through the trash. */
        deleted: (place: string, paths: readonly string[]) => each((marks) => marks.deleted(place, paths)),
        /** Puts files and folders of a place in its trash; their ids there. */
        toTrash: (place: string, on: Drive, paths: readonly string[]) =>
            // the ids line up with the outermost paths: what's inside one goes with it
            then(on.toTrash(paths), (marks, ids) => marks.trashed(place, outermost(paths).map((path, i) => ({ path, id: ids[i]! })))),
        /** Puts items of a place's trash back; where each is now. */
        putBack: (place: string, on: Drive, ids: readonly string[]) => then(on.putBack(ids), (marks, paths) => marks.putBack(place, paths.map((path, i) => ({ id: ids[i]!, path })))),
        removeFromTrash,
        /** Deletes what is past its 30 days from a place's trash. */
        async sweep(place: string, trash: Trash, now = Date.now()) {
            const old = await trash.old(now);
            if (old.length > 0) await removeFromTrash(place, trash, old);
        },
    };
}
export type Following = ReturnType<typeof following>;
