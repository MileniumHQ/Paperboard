import type { JSX } from "solid-js";
import { getVarCss } from "./theme";

// Text with a look, as programs write it to a terminal: a code (SGR) such as
// "ESC [ 1 m" for bold stands before what looks different. The native window
// reads the same (native/paper/src/styled.rs).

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

export interface AnsiText {
    text: string;
    look: AnsiLook;
}

export interface AnsiSegment {
    text: string;
    style: JSX.CSSProperties;
}

type Format = "bold" | "italic" | "underline" | "strikethrough" | "hidden";

const FORMATS: readonly (readonly [Format, on: number, off: number])[] = [
    ["bold", 1, 22],
    ["italic", 3, 23],
    ["underline", 4, 24],
    ["hidden", 8, 28],
    ["strikethrough", 9, 29],
];

/** the theme's colors for a terminal's 16; the last 8 are the first, brighter */
const TOKENS = ["text-subtle", "danger", "success", "warning", "primary", "extra-2", "extra-1", "text"];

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

/** Björn Ottosson's Oklab, which CSS has as oklab() */
function oklab(color: string): [number, number, number] {
    const [r, g, b] = [1, 3, 5].map((at) => {
        const part = parseInt(color.slice(at, at + 2), 16) / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
}

/**
 * Programs pick colors to be read on black. One that can't be read on the
 * theme's surfaces is drawn as light or dark as it has to be, with its hue, and
 * is still a little lighter than one that was darker.
 */
export function ansiColor(color: number | string): string {
    if (typeof color === "number") return getVarCss(color === 8 ? TOKENS[0]! : TOKENS[color % 8]!);
    const [lightness, a, b] = oklab(color);
    const step = (lightness / 10).toFixed(4);
    const readable = `clamp(${getVarCss("ansi-darkest")} + ${step}, ${lightness.toFixed(4)}, ${getVarCss("ansi-lightest")} + ${step})`;
    return `oklab(${readable} ${a.toFixed(4)} ${b.toFixed(4)})`;
}

export function ansiStyle(look: AnsiLook): JSX.CSSProperties {
    const style: JSX.CSSProperties = {};
    if (look.color !== undefined) style.color = ansiColor(look.color);
    if (look.background !== undefined) {
        style.background = typeof look.background === "string" ? look.background : ansiColor(look.background);
        // on a color of its own it's whichever can be read
        const light = typeof look.background === "string" ? oklab(look.background)[0] > 0.65 : [3, 7, 11, 15].includes(look.background);
        style.color = light ? "black" : "white";
    }
    if (look.bold) style["font-weight"] = getVarCss("weight-bold");
    if (look.italic) style["font-style"] = "italic";
    const lines = [look.underline && "underline", look.strikethrough && "line-through"].filter(Boolean);
    if (lines.length) style["text-decoration"] = lines.join(" ");
    return style;
}

export function cleanTerminalLine(rawLine: string): string {
    if (!rawLine) return "";
    // \r overwrites the line, keep last segment
    const carriageParts = rawLine.split("\r");
    const line = carriageParts[carriageParts.length - 1] ?? rawLine;
    return line;
}

export function stripAnsi(input: string): string {
    return readAnsi(cleanTerminalLine(input)).map((run) => run.text).join("");
}

export function parseAnsiToSegments(input: string): AnsiSegment[] {
    return readAnsi(cleanTerminalLine(input)).map(({ text, look }) => ({
        text: look.hidden ? text.replace(/\S/gu, "▒") : text,
        style: ansiStyle(look),
    }));
}
