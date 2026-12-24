// The text as one cell for each character, so an offset into the cells is an
// offset into the text. Internal: what goes in and out is ANSI text.
import { readAnsi, sameLook, writeAnsi, type AnsiLook } from "../../utils/ansi";

export interface Cell {
    text: string;
    look: AnsiLook;
}

export interface Limits {
    lines?: number;
    maxLength?: number;
}

export const toCells = (value: string): Cell[] => readAnsi(value).flatMap(({ text, look }) => Array.from(text, (char) => ({ text: char, look })));
export const fromCells = (cells: readonly Cell[]): string => writeAnsi(cells);

const breaks = (cells: readonly Cell[]) => cells.filter((cell) => cell.text === "\n").length;

/** Puts cells in place of [start, end). A line too many becomes a space, and what's over the length is left out. */
export function replaceCells(cells: readonly Cell[], start: number, end: number, added: readonly Cell[], limits: Limits): { cells: Cell[]; caret: number } {
    const [before, after] = [cells.slice(0, start), cells.slice(end)];
    const kept = breaks(before) + breaks(after);
    let lines = Math.max(1, limits.lines ?? Infinity) - 1 - kept;
    let room = (limits.maxLength ?? Infinity) - (before.length + after.length - kept);
    const fitting: Cell[] = [];
    for (const cell of added) {
        const isBreak = cell.text === "\n";
        if (isBreak && lines > 0) {
            lines--;
            fitting.push(cell);
        } else if (room > 0) {
            room--;
            fitting.push(isBreak ? { ...cell, text: " " } : cell);
        }
    }
    return { cells: [...before, ...fitting, ...after], caret: start + fitting.length };
}

/** The look that all of [start, end) has, or that what's typed at `start` gets. */
export function lookOf(cells: readonly Cell[], start: number, end = start): AnsiLook {
    const words = cells.slice(start, end).filter((cell) => cell.text !== "\n");
    if (!words.length) return [cells[start - 1], cells[start]].find((cell) => cell && cell.text !== "\n")?.look ?? {};
    const first = words[0]!.look;
    const same = <K extends keyof AnsiLook>(key: K) => (words.every((cell) => cell.look[key] === first[key]) ? first[key] : undefined);
    return {
        bold: same("bold"),
        italic: same("italic"),
        underline: same("underline"),
        strikethrough: same("strikethrough"),
        hidden: same("hidden"),
        color: same("color"),
        background: same("background"),
    };
}

/** The cells in lines, each of runs that look the same. */
export function linesOf(cells: readonly Cell[]): Cell[][] {
    const lines: Cell[][] = [[]];
    for (const cell of cells) {
        const line = lines[lines.length - 1]!;
        const last = line[line.length - 1];
        if (cell.text === "\n") lines.push([]);
        else if (last && sameLook(last.look, cell.look)) last.text += cell.text;
        else line.push({ ...cell });
    }
    return lines;
}
