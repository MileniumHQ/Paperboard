// Marks on Drive's files and folders that stay with them, such as a star or
// a photo's place in an album. A mark follows what it's on: when it is
// renamed or moved, into the trash and back out wherever it lands, and away
// when it is deleted for good. One in the trash is left out until it's back.
import { KeptList, type Kept } from "./kept";

export interface Mark extends Kept {
    /** in the trash: the id of what went there, and where that was */
    trash?: { id: string; from: string };
}

/** Whether something read from a file is a mark. */
export const isMark = (one: unknown): one is Mark => {
    const { place, path, trash } = (one ?? {}) as Partial<Mark>;
    return typeof place === "string" && typeof path === "string" && (trash === undefined || (typeof trash?.id === "string" && typeof trash.from === "string"));
};

export const markKey = ({ place, path, trash }: Mark) => JSON.stringify([place, path, trash?.id]);

/** Whether `path` is `top` or inside it. */
const under = (path: string, top: string) => path === top || path.startsWith(`${top}/`);
/** `path`, under `top`, as it is once `top` is `to`. */
const moveUnder = (path: string, top: string, to: string) => to + path.slice(top.length);

export class Marks<T extends Mark> {
    protected readonly kept: KeptList<T>;

    constructor(options: ConstructorParameters<typeof KeptList<T>>[0]) {
        this.kept = new KeptList(options);
    }

    /** Reads the marks; throws why they can't be read, and refuses changes until they can. */
    open(): Promise<void> {
        return this.kept.open();
    }

    /** Whether the file can't be read just now: no change can be kept until it can. */
    get unreadable(): boolean {
        return this.kept.unreadable;
    }

    /** What was at `from` is at `to` now: its mark, and the marks of what it holds, go along. */
    moved(from: Kept, to: Kept): Promise<boolean> {
        return this.kept.change((kept) => kept.map((one) => (!one.trash && one.place === from.place && under(one.path, from.path) ? { ...one, place: to.place, path: moveUnder(one.path, from.path, to.path) } : one)));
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
                return item ? { ...one, path: moveUnder(one.path, one.trash!.from, item.path), trash: undefined } : one;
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
}
