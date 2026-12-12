// The files and folders given a star, kept in the panel's data: where each
// is, the last one starred first. A star follows what it's on: when it is
// renamed or moved, into the trash and back out wherever it lands, and away
// when it is deleted for good. One in the trash, or on a disk that's out,
// is left out of the list until it's back.
import type { Starred } from "./contract";
import type { Drive } from "./drive";
import { KeptList, present, type Kept } from "./kept";
import { t } from "../lang";

interface Star extends Kept {
    /** in the trash: the id of what went there, and where that was */
    trash?: { id: string; from: string };
}

const isStar = (one: unknown): one is Star => {
    const { place, path, trash } = (one ?? {}) as Partial<Star>;
    return typeof place === "string" && typeof path === "string" && (trash === undefined || (typeof trash?.id === "string" && typeof trash.from === "string"));
};

/** Whether `path` is `top` or inside it. */
const under = (path: string, top: string) => path === top || path.startsWith(`${top}/`);
/** `path`, under `top`, as it is once `top` is `to`. */
const moveUnder = (path: string, top: string, to: string) => to + path.slice(top.length);

export class Stars {
    private readonly kept: KeptList<Star>;

    /** `onUnread` hears that the file can't be read (with why), or can again (null). */
    constructor(file: string, onUnread?: (error: Error | null) => void) {
        this.kept = new KeptList({ file, cannotRead: (file, error) => t("errors.starredCannotRead", { file, error }), unreadIn: (file, error) => t("errors.starredUnreadIn", { file, error }),
 isKept: isStar, same: (a, b) => a.place === b.place && a.path === b.path && a.trash?.id === b.trash?.id, onUnread });
    }

    /** Reads the stars; throws why they can't be read, and refuses changes until they can. */
    open(): Promise<void> {
        return this.kept.open();
    }

    /** Whether the file can't be read just now: no change can be kept until it can. */
    get unreadable(): boolean {
        return this.kept.unreadable;
    }

    /** Gives files and folders a star, or takes it away. Whether anything changed. */
    set(place: string, paths: readonly string[], starred: boolean): Promise<boolean> {
        return this.kept.change((kept) => {
            const others = kept.filter((one) => one.trash || !(one.place === place && paths.includes(one.path)));
            return starred ? [...paths.map((path) => ({ place, path })), ...others] : others;
        });
    }

    /** What was at `from` is at `to` now: its star, and the stars of what it holds, go along. */
    moved(from: Kept, to: Kept): Promise<boolean> {
        return this.kept.change((kept) => kept.map((one) => (!one.trash && one.place === from.place && under(one.path, from.path) ? { place: to.place, path: moveUnder(one.path, from.path, to.path) } : one)));
    }

    /** These went to the trash, each under its id there. */
    trashed(place: string, items: readonly { path: string; id: string }[]): Promise<boolean> {
        return this.kept.change((kept) =>
            kept.map((one) => {
                const item = one.trash ? undefined : items.find(({ path }) => one.place === place && under(one.path, path));
                return item ? { ...one, trash: { id: item.id, from: item.path } } : one;
            }),
        );
    }

    /** Items of the trash were put back, each where it landed. */
    putBack(place: string, items: readonly { id: string; path: string }[]): Promise<boolean> {
        return this.kept.change((kept) =>
            kept.map((one) => {
                const item = one.place === place && one.trash ? items.find(({ id }) => id === one.trash!.id) : undefined;
                return item ? { place, path: moveUnder(one.path, one.trash!.from, item.path) } : one;
            }),
        );
    }

    /** Items of the trash were deleted for good. */
    removed(place: string, ids: readonly string[]): Promise<boolean> {
        return this.kept.change((kept) => kept.filter((one) => !(one.place === place && one.trash && ids.includes(one.trash.id))));
    }

    /** These were deleted for good, with all they held, without going through the trash. */
    deleted(place: string, paths: readonly string[]): Promise<boolean> {
        return this.kept.change((kept) => kept.filter((one) => one.trash || !(one.place === place && paths.some((path) => under(one.path, path)))));
    }

    /** The ones that are there. `drive` opens a place, or answers null while it isn't here. */
    async list(drive: (place: string) => Promise<Drive | null>): Promise<Starred[]> {
        return (await present((await this.kept.all()).filter((one) => !one.trash), drive)).map(({ place, entry }) => ({ place, entry }));
    }
}
