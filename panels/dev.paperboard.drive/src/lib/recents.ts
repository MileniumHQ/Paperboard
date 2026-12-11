// The files that were opened or came in through Drive, the last one first:
// where each is, kept in the panel's data. Ones that are gone are left out,
// and come back with the disk they're on.
import type { Recent } from "./contract";
import type { Drive } from "./drive";
import { KeptList, present, type Kept } from "./kept";
import { t } from "../lang";

const KEPT = 100;

interface Opened extends Kept {
    /** ms since the epoch */
    at: number;
}

const isOpened = (one: unknown): one is Opened => {
    const { place, path, at } = (one ?? {}) as Partial<Opened>;
    return typeof place === "string" && typeof path === "string" && typeof at === "number";
};

export class Recents {
    private readonly kept: KeptList<Opened>;

    constructor(file: string) {
        this.kept = new KeptList({ file, cannotRead: (file, error) => t("errors.recentsCannotRead", { file, error }), unreadIn: (file, error) => t("errors.recentsUnreadIn", { file, error }),
 isKept: isOpened, same: (a, b) => a.place === b.place && a.path === b.path });
    }

    /** Reads what was kept; one that can't be read is started over, as it's only a convenience. */
    async open(): Promise<void> {
        try {
            await this.kept.open();
        } catch (err) {
            this.kept.forgetUnread();
            throw err;
        }
    }

    /** Files were opened, or came in. */
    async add(place: string, paths: readonly string[], at = Date.now()): Promise<void> {
        // the older entry of one opened again goes before the list is cut, so it keeps its length
        await this.kept.change((kept) => [...paths.map((path) => ({ place, path, at })), ...kept.filter((one) => !(one.place === place && paths.includes(one.path)))].slice(0, KEPT));
    }

    /** The ones that are there. `drive` opens a place, or answers null while it isn't here. */
    async list(drive: (place: string) => Promise<Drive | null>): Promise<Recent[]> {
        return (await present(await this.kept.all(), drive)).filter(({ entry }) => entry.kind === "file").map(({ place, at, entry }) => ({ place, at, entry }));
    }
}
