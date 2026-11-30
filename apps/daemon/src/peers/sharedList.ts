// A list of facts every paired computer holds the same copy of: one line
// per name, the newest wins, and any two computers bring each other up to
// date by handing their lines over (Peers does). The computers are one (local/shared.json), and what
// each panel shares is one (sync/, panelSync.ts).
//
// "Newest" is counted, never timed: a line changed here counts one past
// every line seen here, so a wrong clock decides nothing. A line taken out
// stays as gone, so a computer that missed it can't bring it back; only
// start() can, which begins the line's next life.
//
// A line this version doesn't know is kept and handed on as it came.
import * as path from "path";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { readStateFileSync, writeJsonAtomicSync } from "../core/storage";
import { logger } from "../core/logger";

const LINES_MAX = 2000;
const VALUE_MAX = 16 * 1024;
// far past any real count, and far below where counting by one stops working
const COUNT_MAX = 2 ** 48;

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0 && (value as number) < COUNT_MAX;

function isLine(line: SharedLine): boolean {
    return !!line && typeof line.key === "string" && line.key.length > 0 && line.key.length <= 256
        && typeof line.by === "string" && line.by.length <= 128
        && isCount(line.count) && isCount(line.life)
        && line.value !== undefined && JSON.stringify(line.value).length <= VALUE_MAX;
}

/** whether a is what stands when both are known */
export function wins(a: SharedLine, b: SharedLine): boolean {
    if (a.life !== b.life) return a.life > b.life;
    if (!!a.gone !== !!b.gone) return !!a.gone;
    if (a.count !== b.count) return a.count > b.count;
    return a.by > b.by;
}

export class SharedList {
    private lines: Map<string, SharedLine>;

    constructor(
        private readonly file: string,
        /** whether a line's value is what its name says; one that isn't is left out */
        private readonly makesSense: (line: SharedLine) => boolean,
        /** how many gone lines are remembered, the newest: the same ones on every computer that heard the same lines */
        private readonly goneMax = Infinity,
    ) {
        const kept = readStateFileSync<{ lines?: SharedLine[] }>(file, {}, path.basename(file)).lines ?? [];
        this.lines = new Map(kept.filter((line) => this.allows(line)).map((line) => [line.key, line]));
    }

    all(): SharedLine[] {
        return [...this.lines.values()];
    }

    get(key: string): SharedLine | undefined {
        return this.lines.get(key);
    }

    /** Changes a line. False when it already said that, or is gone. */
    set(key: string, value: unknown, by: string): boolean {
        const line = this.lines.get(key);
        if (line?.gone || (line && JSON.stringify(line.value) === JSON.stringify(value))) return false;
        this.put([{ key, value, by, count: this.next(), life: line?.life ?? 1 }]);
        return true;
    }

    /** Adds a line, or brings a gone one back; `past` is a life it must outlive. */
    start(key: string, value: unknown, by: string, past = 0): void {
        const line = this.lines.get(key);
        const life = Math.max(line ? (line.gone ? line.life + 1 : line.life) : 1, past + 1);
        this.put([{ key, value, by, count: this.next(), life }]);
    }

    /** Takes a line out, for good. False when it isn't there. `forget`: what it said goes too. */
    end(key: string, by: string, forget = false): boolean {
        const line = this.lines.get(key);
        if (!line || line.gone) return false;
        this.put([{ ...line, by, count: this.next(), gone: true, ...(forget ? { value: null } : {}) }]);
        return true;
    }

    /** Another computer's lines: those that are newer stand. Whether anything changed. */
    take(lines: readonly SharedLine[]): boolean {
        const newer = lines.filter((line) => {
            if (!this.allows(line)) return false;
            const known = this.lines.get(line.key);
            return known ? wins(line, known) : true;
        });
        if (newer.length === 0) return false;
        const added = newer.filter((line) => !this.lines.has(line.key)).length;
        if (this.lines.size + added > LINES_MAX) throw new Error(`${path.basename(this.file)} holds at most ${LINES_MAX} lines`);
        return this.put(newer);
    }

    /** Forgets every line but these, without saying they are gone. */
    keepOnly(keys: readonly string[]): void {
        this.save(new Map([...this.lines].filter(([key]) => keys.includes(key))));
    }

    private allows(line: SharedLine): boolean {
        if (isLine(line) && this.makesSense(line)) return true;
        logger.warn(`[peers] a line of ${path.basename(this.file)} makes no sense and is left out: ${String(line?.key).slice(0, 100)}`);
        return false;
    }

    private next(): number {
        let count = 0;
        for (const line of this.lines.values()) count = Math.max(count, line.count);
        return count + 1;
    }

    // whether any of them stands
    private put(lines: readonly SharedLine[]): boolean {
        const next = new Map(this.lines);
        for (const { key, value, count, by, life, gone } of lines) next.set(key, { key, value, count, by, life, ...(gone ? { gone } : {}) });
        const gone = [...next.values()].filter((line) => line.gone);
        if (gone.length > this.goneMax) {
            gone.sort((a, b) => b.count - a.count || (a.by === b.by ? (a.key < b.key ? -1 : 1) : a.by < b.by ? -1 : 1));
            for (const line of gone.slice(this.goneMax)) next.delete(line.key);
        }
        // heard again, after it was forgotten
        if (!lines.some((line) => next.has(line.key))) return false;
        this.save(next);
        return true;
    }

    // memory says what the disk does
    private save(lines: Map<string, SharedLine>): void {
        writeJsonAtomicSync(this.file, { lines: [...lines.values()] }, { mode: 0o600 });
        this.lines = lines;
    }
}
