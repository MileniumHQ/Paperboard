// The files and folders given a star, kept in the panel's data: where each
// is, the last one starred first. A star follows what it's on (marks.ts).
// One in the trash, or on a disk that's out, is left out of the list until
// it's back.
import type { Starred } from "./contract";
import type { Drive } from "./drive";
import { present } from "./kept";
import { isMark, markKey, Marks, type Mark } from "./marks";
import { t } from "../lang";

export class Stars extends Marks<Mark> {
    /** `onUnread` hears that the file can't be read (with why), or can again (null). */
    constructor(file: string, onUnread?: (error: Error | null) => void) {
        super({ file, cannotRead: (file, error) => t("errors.starredCannotRead", { file, error }), unreadIn: (file, error) => t("errors.starredUnreadIn", { file, error }), isKept: isMark, key: markKey, onUnread });
    }

    /** Gives files and folders a star, or takes it away. Whether anything changed. */
    set(place: string, paths: readonly string[], starred: boolean): Promise<boolean> {
        return this.kept.change((kept) => {
            const others = kept.filter((one) => one.trash || !(one.place === place && paths.includes(one.path)));
            return starred ? [...paths.map((path) => ({ place, path })), ...others] : others;
        });
    }

    /** The ones that are there. `drive` opens a place, or answers null while it isn't here. */
    async list(drive: (place: string) => Promise<Drive | null>): Promise<Starred[]> {
        return (await present((await this.kept.all()).filter((one) => !one.trash), drive)).map(({ place, entry }) => ({ place, entry }));
    }
}
