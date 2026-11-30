// What one panel shares (sync/<panel id>.json): its values, and how much of
// what each computer changed this one has heard (`seen`).
//
// A change carries who made it and a number past every number known there. A
// line another computer doesn't hold, though it has heard that change, was
// taken out there, so nothing has to be kept of what was deleted, however
// long a computer was off. It holds only when all of a computer's lines are
// heard together: a list with one that makes no sense is refused whole.
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import type { PanelLine, PanelList } from "@mileniumhq/paperapi/protocol";
import { logger } from "../core/logger";
import { readStateFileSync, writeJsonAtomicSync } from "../core/storage";

// far more than a panel may share: several computers' lists that met
const LINES_MAX = 2000;
export const VALUE_MAX = 16 * 1024;
export const KEY_MAX = 256;
// far past any real count, and far below where counting by one stops working
const COUNT_MAX = 2 ** 48;

interface Kept {
    /** what this file's changes are made as: a lost file's changes are never taken for its next one's */
    self: string;
    lines: Map<string, PanelLine>;
    seen: Map<string, number>;
}

const isWriter = (by: unknown): by is string => typeof by === "string" && /^[0-9a-f]{16}$/.test(by);
const isCount = (count: unknown): count is number => Number.isInteger(count) && (count as number) > 0 && (count as number) < COUNT_MAX;

/** "field/name" */
export const isKey = (key: unknown): key is string => typeof key === "string" && key.length <= KEY_MAX && key.split("/").length === 2;

const isLine = (line: PanelLine, seen: Map<string, number>): boolean =>
    !!line && isKey(line.key) && isWriter(line.by) && isCount(line.count) && (seen.get(line.by) ?? 0) >= line.count
    && line.value !== undefined && line.value !== null && JSON.stringify(line.value).length <= VALUE_MAX;

const later = (a: PanelLine, b: PanelLine): boolean => (a.count === b.count ? a.by > b.by : a.count > b.count);
const same = (a: PanelLine | undefined, b: PanelLine | undefined): boolean => a?.by === b?.by && a?.count === b?.count;

function readList({ self, lines, seen }: PanelList): Kept {
    const heard = new Map(Object.entries(seen));
    if (!isWriter(self) || ![...heard].every(([by, count]) => isWriter(by) && isCount(count)) || !lines.every((line) => isLine(line, heard))) {
        throw new Error("A list of shared values makes no sense, so none of it is taken");
    }
    return { self, lines: new Map(lines.map(({ key, value, by, count }) => [key, { key, value, by, count }])), seen: heard };
}

export class PanelLines {
    private kept: Kept;
    private print: string | null = null;

    constructor(private readonly file: string) {
        // one that can't be read now is left alone: it may be whole
        const read = readStateFileSync<PanelList>(file, { self: newWriter(), lines: [], seen: {} }, path.basename(file));
        try {
            this.kept = readList(read);
        } catch (err) {
            const aside = `${file}.corrupt-${Date.now()}`;
            fs.renameSync(file, aside);
            logger.error(`[peers] ${path.basename(file)} makes no sense, and is kept as ${aside}:`, err); // quiet: it starts anew, and what other computers hold comes back from them
            this.kept = { self: newWriter(), lines: new Map(), seen: new Map() };
        }
    }

    all(): PanelLine[] {
        return [...this.kept.lines.values()];
    }

    /** all of it, as another computer hears it */
    list(): PanelList {
        return { self: this.kept.self, lines: this.all(), seen: Object.fromEntries(this.kept.seen) };
    }

    /** the same on every computer that holds the same; null while nothing was ever shared */
    fingerprint(): string | null {
        if (this.kept.seen.size === 0) return null;
        if (this.print) return this.print;
        const said = [...this.all().map(({ key, by, count }) => [key, by, count]), ...this.kept.seen].map((part) => JSON.stringify(part)).sort();
        return (this.print = crypto.createHash("sha256").update(said.join("\n")).digest("base64url"));
    }

    /** Changes a value. False when it already was so. */
    set(key: string, value: unknown): boolean {
        const before = this.kept.lines.get(key);
        if (before && JSON.stringify(before.value) === JSON.stringify(value)) return false;
        const { self, lines, seen } = this.kept;
        const count = Math.max(0, ...seen.values()) + 1;
        this.save({ self, lines: new Map(lines).set(key, { key, value, by: self, count }), seen: new Map(seen).set(self, count) });
        return true;
    }

    /** Takes a value out, or all of them. False when there was none. */
    delete(key?: string): boolean {
        const lines = new Map(this.kept.lines);
        if (key === undefined) lines.clear();
        else lines.delete(key);
        if (lines.size === this.kept.lines.size) return false;
        this.save({ ...this.kept, lines });
        return true;
    }

    /** Another computer's list. Whether anything changed here. */
    take(list: PanelList): boolean {
        const theirs = readList(list);
        // it forgot changes of its own: it hears them first, and makes what it changed since anew
        if ((this.kept.seen.get(theirs.self) ?? 0) > (theirs.seen.get(theirs.self) ?? 0)) return false;
        const mine = this.remembering(theirs);
        const lines = new Map<string, PanelLine>();
        for (const key of new Set([...mine.lines.keys(), ...theirs.lines.keys()])) {
            const [own, other] = [mine.lines.get(key), theirs.lines.get(key)];
            // one the other side heard and no longer holds was changed or taken out there
            const standing = same(own, other) ? [own!] : [
                ...(own && (theirs.seen.get(own.by) ?? 0) < own.count ? [own] : []),
                ...(other && (mine.seen.get(other.by) ?? 0) < other.count ? [other] : []),
            ];
            if (standing.length > 0) lines.set(key, standing.reduce((a, b) => (later(a, b) ? a : b)));
        }
        if (lines.size > LINES_MAX) throw new Error(`The computers share more than ${LINES_MAX} values of one panel`);
        const seen = new Map(mine.seen);
        for (const [by, count] of theirs.seen) seen.set(by, Math.max(count, seen.get(by) ?? 0));
        const unchanged = mine === this.kept && lines.size === mine.lines.size && [...lines].every(([key, line]) => same(line, mine.lines.get(key)))
            && seen.size === mine.seen.size && [...seen].every(([by, count]) => mine.seen.get(by) === count);
        if (unchanged) return false;
        this.save({ self: mine.self, lines, seen });
        return true;
    }

    // Another computer heard changes this one doesn't remember making: the
    // file is an older copy, put back. What was changed here since then is
    // made anew, or it would be taken for something long taken out, and
    // nothing of the forgotten changes counts as heard here.
    private remembering(theirs: Kept): Kept {
        const { self, lines, seen } = this.kept;
        if ((theirs.seen.get(self) ?? 0) <= (seen.get(self) ?? 0)) return this.kept;
        const next: Kept = { self: newWriter(), lines: new Map(lines), seen: new Map(seen) };
        next.seen.delete(self);
        let count = Math.max(0, ...seen.values(), ...theirs.seen.values());
        for (const line of lines.values()) {
            if (line.by !== self) continue;
            const other = theirs.lines.get(line.key);
            if (other && (other.count > line.count || (same(line, other) && JSON.stringify(line.value) === JSON.stringify(other.value)))) continue;
            next.lines.set(line.key, { ...line, by: next.self, count: ++count });
            next.seen.set(next.self, count);
        }
        return next;
    }

    // memory says what the disk does
    private save(next: Kept): void {
        writeJsonAtomicSync(this.file, { self: next.self, seen: Object.fromEntries(next.seen), lines: [...next.lines.values()] } satisfies PanelList, { mode: 0o600 });
        this.kept = next;
        this.print = null;
    }
}

const newWriter = (): string => crypto.randomBytes(8).toString("hex");
