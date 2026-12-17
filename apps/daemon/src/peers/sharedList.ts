// The list of facts every paired computer holds the same copy of: one line
// per name, the newest wins, and any two computers bring each other up to
// date by handing their lines over (Peers does). Kept in local/shared.json.
//
// "Newest" is counted, never timed: a line changed here counts one past
// every line seen here, so a wrong clock decides nothing. A line taken out
// stays as gone, so a computer that missed it can't bring it back; only
// start() can, which begins the line's next life.
//
// A line this version doesn't know is kept and handed on as it came.
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { isRecord, readStateFileSync, writeJsonAtomicSync } from "../core/storage";
import { logger } from "../core/logger";

const LINES_MAX = 2000;
/** the most a line's value may say, as JSON */
export const LINE_VALUE_MAX = 16 * 1024;
// far past any real count, and far below where counting by one stops working
const COUNT_MAX = 2 ** 48;

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0 && (value as number) < COUNT_MAX;

function isLine(line: SharedLine): boolean {
    return !!line && typeof line.key === "string" && line.key.length > 0 && line.key.length <= 256
        && typeof line.by === "string" && line.by.length <= 128
        && isCount(line.count) && isCount(line.life)
        && line.value !== undefined && JSON.stringify(line.value).length <= LINE_VALUE_MAX;
}

/** whether a is what stands when both are known */
export function wins(a: SharedLine, b: SharedLine): boolean {
    if (a.life !== b.life) return a.life > b.life;
    if (!!a.gone !== !!b.gone) return !!a.gone;
    if (a.count !== b.count) return a.count > b.count;
    return a.by > b.by;
}

export class SharedList {
    /** what the disk says */
    private lines: Map<string, SharedLine>;
    /** while edit() runs: the list as its changes leave it, saved once they are all made */
    private draft: Map<string, SharedLine> | null = null;

    constructor(
        private readonly file: string,
        /** whether a line's value is what its name says; one that isn't is left out */
        private readonly makesSense: (line: SharedLine) => boolean,
    ) {
        const kept = readStateFileSync<{ lines: SharedLine[] }>(file, { lines: [] }, "shared list", (read) => isRecord(read) && Array.isArray(read.lines)).lines;
        this.lines = new Map(kept.filter((line) => this.allows(line)).map((line) => [line.key, line]));
    }

    all(): SharedLine[] {
        return [...this.now.values()];
    }

    get(key: string): SharedLine | undefined {
        return this.now.get(key);
    }

    /**
     * Makes the changes `run` makes as one: the list is saved once they are
     * all made, so a crash leaves it as it was or with all of them, and
     * none is kept when `run` throws. `run` doesn't wait on anything.
     */
    edit<T>(run: () => T): T {
        if (this.draft) return run();
        this.draft = new Map(this.lines);
        try {
            const result = run();
            this.save(this.draft);
            return result;
        } finally {
            this.draft = null;
        }
    }

    private get now(): Map<string, SharedLine> {
        return this.draft ?? this.lines;
    }

    /** Changes a line. False when it already said that, or is gone. */
    set(key: string, value: unknown, by: string): boolean {
        const line = this.now.get(key);
        if (line?.gone || (line && JSON.stringify(line.value) === JSON.stringify(value))) return false;
        this.put([{ key, value, by, count: this.next(), life: line?.life ?? 1 }]);
        return true;
    }

    /** Adds a line, or brings a gone one back; `past` is a life it must outlive. */
    start(key: string, value: unknown, by: string, past = 0): void {
        const line = this.now.get(key);
        const life = Math.max(line ? (line.gone ? line.life + 1 : line.life) : 1, past + 1);
        this.put([{ key, value, by, count: this.next(), life }]);
    }

    /** Takes a line out, for good, saying `value` last when given. False when it isn't there. */
    end(key: string, by: string, value?: unknown): boolean {
        const line = this.now.get(key);
        if (!line || line.gone) return false;
        this.put([{ ...line, ...(value !== undefined && { value }), by, count: this.next(), gone: true }]);
        return true;
    }

    /** Another computer's lines: those that are newer stand. Whether anything changed. */
    take(lines: readonly SharedLine[]): boolean {
        const newer = new Map<string, SharedLine>();
        for (const line of lines) {
            if (!this.allows(line)) continue;
            const known = newer.get(line.key) ?? this.now.get(line.key);
            if (!known || wins(line, known)) newer.set(line.key, line);
        }
        if (newer.size === 0) return false;
        const added = [...newer.keys()].filter((key) => !this.now.has(key)).length;
        if (this.now.size + added > LINES_MAX) throw new Error(`The shared list holds at most ${LINES_MAX} lines`);
        this.put([...newer.values()]);
        return true;
    }

    /** Forgets every line but these, without saying they are gone. */
    keepOnly(keys: readonly string[]): void {
        this.change(new Map([...this.now].filter(([key]) => keys.includes(key))));
    }

    /** whether a line from elsewhere can stand here; one that can't is logged */
    allows(line: SharedLine): boolean {
        if (isLine(line) && this.makesSense(line)) return true;
        logger.warn(`[peers] a line of the shared list makes no sense and is left out: ${String(line?.key).slice(0, 100)}`);
        return false;
    }

    private next(): number {
        let count = 0;
        for (const line of this.now.values()) count = Math.max(count, line.count);
        return count + 1;
    }

    private put(lines: readonly SharedLine[]): void {
        const next = new Map(this.now);
        for (const { key, value, count, by, life, gone } of lines) next.set(key, { key, value, count, by, life, ...(gone ? { gone: true as const } : {}) });
        this.change(next);
    }

    private change(lines: Map<string, SharedLine>): void {
        if (this.draft) this.draft = lines;
        else this.save(lines);
    }

    // memory says what the disk does
    private save(lines: Map<string, SharedLine>): void {
        writeJsonAtomicSync(this.file, { lines: [...lines.values()] }, { mode: 0o600 });
        this.lines = lines;
    }
}
