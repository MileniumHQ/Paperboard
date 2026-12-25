import type { JSX } from "solid-js";
import { getVarCss } from "../../utils/theme";

// Text with a look, as programs write it to a terminal: a code (SGR) such as
// "ESC [ 1 m" for bold stands before what looks different. The native window
// reads the same (packages/paper/src/styled.rs).

export interface AnsiLook {
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strikethrough?: boolean;
    /** its place shows, but not what it says */
    hidden?: boolean;
    /** one of the terminal's 16 colors, or "#rrggbb" */
    color?: number | string;
    background?: number | string;
}

/** A color as it is drawn on light and on dark. */
export interface AnsiShade {
    /** "#rrggbb", as it is written in the text */
    color: string;
    light?: string;
    dark?: string;
}

export interface AnsiText {
    text: string;
    look: AnsiLook;
}

type Format = "bold" | "italic" | "underline" | "strikethrough" | "hidden";

const FORMATS: readonly (readonly [Format, on: number, off: number])[] = [
    ["bold", 1, 22],
    ["italic", 3, 23],
    ["underline", 4, 24],
    ["hidden", 8, 28],
    ["strikethrough", 9, 29],
];

// what a terminal is told: a CSI or OSC sequence, another escape, or a control
// character that isn't a tab or a line break
// eslint-disable-next-line no-control-regex
const CODES = /\x1b\[([0-?]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*$|\x1b[^[\]]?|[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f-\x9f]/g;

const hex = (red: number, green: number, blue: number) =>
    "#" + [red, green, blue].map((part) => Math.min(part, 255).toString(16).padStart(2, "0")).join("");

/** one of the 256 colors of later terminals */
function numbered(number: number): number | string {
    if (number < 16) return number;
    if (number >= 232) return hex(8 + 10 * (number - 232), 8 + 10 * (number - 232), 8 + 10 * (number - 232));
    const level = (step: number) => (step ? 55 + 40 * step : 0);
    return hex(level(Math.floor((number - 16) / 36)), level(Math.floor((number - 16) / 6) % 6), level((number - 16) % 6));
}

function readLook(before: AnsiLook, codes: string): AnsiLook {
    let look = { ...before };
    const numbers = codes.split(";").map(Number);
    for (let code = numbers.shift(); code !== undefined; code = numbers.shift()) {
        if (code === 0) look = {};
        const format = FORMATS.find(([, on, off]) => code === on || code === off);
        if (format) look[format[0]] = code === format[1] || undefined;
        const [which, first] = code >= 100 ? (["background", 92] as const) : code >= 90 ? (["color", 82] as const) : code >= 40 ? (["background", 40] as const) : (["color", 30] as const);
        if ((code >= 30 && code < 38) || (code >= 40 && code < 48) || (code >= 90 && code < 98) || (code >= 100 && code < 108)) look[which] = code - first;
        if (code === 39 || code === 49) look[which] = undefined;
        if (code === 38 || code === 48) {
            const kind = numbers.shift();
            if (kind === 5) look[which] = numbered(numbers.shift() ?? 0);
            if (kind === 2) look[which] = hex(numbers.shift() ?? 0, numbers.shift() ?? 0, numbers.shift() ?? 0);
        }
    }
    return look;
}

export const sameLook = (one: AnsiLook, other: AnsiLook) =>
    one.color === other.color && one.background === other.background && FORMATS.every(([format]) => !one[format] === !other[format]);

/** the text in runs that look the same, without anything else a terminal is told */
export function readAnsi(input: string): AnsiText[] {
    const runs: AnsiText[] = [];
    let look: AnsiLook = {};
    const push = (text: string) => {
        const last = runs[runs.length - 1];
        if (!text) return;
        if (last && sameLook(last.look, look)) last.text += text;
        else runs.push({ text, look });
    };
    let end = 0;
    for (const match of input.matchAll(CODES)) {
        push(input.slice(end, match.index));
        end = match.index + match[0].length;
        if (match[2] === "m") look = readLook(look, match[1] ?? "");
    }
    push(input.slice(end));
    return runs;
}

const colorCode = (color: number | string, base: number) =>
    typeof color === "string"
        ? `;${base + 8};2;${[1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)).join(";")}`
        : `;${color < 8 ? base + color : base + 52 + color}`;

/** what readAnsi reads */
export function writeAnsi(runs: readonly AnsiText[]): string {
    let last: AnsiLook = {};
    let out = "";
    for (const { text, look } of runs) {
        if (!sameLook(last, look)) {
            const formats = FORMATS.filter(([format]) => look[format]).map(([, on]) => `;${on}`).join("");
            const color = look.color === undefined ? "" : colorCode(look.color, 30);
            out += `\x1b[0${formats}${color}${look.background === undefined ? "" : colorCode(look.background, 40)}m`;
        }
        out += text;
        last = look;
    }
    return out;
}

/** the 16 colors as PaperConsole draws them (utils/ansi.ts): red, green and blue */
const NAMED = [
    "0, 0, 0", "187, 0, 0", "0, 187, 0", "187, 187, 0", "0, 0, 187", "187, 0, 187", "0, 187, 187", "255, 255, 255",
    "85, 85, 85", "255, 85, 85", "0, 255, 0", "255, 255, 85", "85, 85, 255", "255, 85, 255", "85, 255, 255", "255, 255, 255",
];

/** What draws a color: its shade for the theme if it has one, or just as it was written. */
export function ansiColor(color: number | string, shades: readonly AnsiShade[] = []): string {
    if (typeof color === "number") return `rgb(${NAMED[color]})`;
    const own = shades.find((shade) => shade.color === color);
    return own?.light && own.dark ? `light-dark(${own.light}, ${own.dark})` : color;
}

export function ansiStyle(look: AnsiLook, shades?: readonly AnsiShade[]): JSX.CSSProperties {
    const style: JSX.CSSProperties = {};
    if (look.color !== undefined) style.color = ansiColor(look.color, shades);
    if (look.background !== undefined) style.background = ansiColor(look.background, shades);
    if (look.bold) style["font-weight"] = getVarCss("weight-bold");
    if (look.italic) style["font-style"] = "italic";
    const lines = [look.underline && "underline", look.strikethrough && "line-through"].filter(Boolean);
    if (lines.length) style["text-decoration"] = lines.join(" ");
    return style;
}
