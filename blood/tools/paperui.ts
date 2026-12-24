// Writes what the Blood app takes from PaperUI: the names its props accept and the values of its
// tokens. Run it after changing either one there: `bun blood/tools/paperui.ts`.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as types from "../../packages/paperui/src/types";
import { PRESETS } from "../../packages/paperui/src/components/PaperText/style";

const blood = join(import.meta.dir, "..");
const styles = join(blood, "../packages/paperui/src/styles");
const NOTICE = "// Written by tools/paperui.ts from packages/paperui. Don't edit it here.\n";

const pascal = (name: string) => name.split("-").map((part) => part[0]!.toUpperCase() + part.slice(1)).join("");
const snake = (name: string) => name.replaceAll("-", "_");

const ENUMS: Record<string, readonly string[]> = {
    LoaderStatus: types.loaderStatuses,
    PaperSpacing: types.spacingSizes,
    PaperSize: types.paperSizes,
    PaperRole: types.paperRoles,
    PaperBackgroundSurface: types.backgroundSurfaces,
    PaperColor: types.paperColors,
    PaperTextPreset: types.textPresets,
    PaperButtonVariant: types.buttonVariants,
    PaperBadgeVariant: types.badgeVariants,
};

function names(): string {
    const enums = Object.entries(ENUMS).map(
        ([name, values]) =>
            `@derive(std.Json, Copy, Eq, Show) @std.Json(rename_all: "kebab-case")\npub enum ${name} {\n${values.map((value) => `    ${/\d/.test(value) ? `@std.Json(rename: "${value}") ` : ""}${pascal(value)}\n`).join("")}}\n`,
    );
    return `${NOTICE}/// The names PaperUI's props accept.\nnamespace paper\n\n${enums.join("\n")}`;
}

type Tokens = Map<string, string>;

function declarations(css: string): Tokens {
    const found: Tokens = new Map();
    for (const [, name, value] of css.matchAll(/--paper-([\w-]+):\s*([^;]+);/g)) found.set(name!, value!.replace(/\s+/g, " ").trim());
    return found;
}

/** the body of the first rule whose selector holds `selector` */
function rule(css: string, selector: string): string {
    const at = css.indexOf(selector);
    if (at < 0) throw new Error(`no rule for ${selector}`);
    const open = css.indexOf("{", at);
    return css.slice(open + 1, css.indexOf("\n}", open));
}

const read = (name: string) => readFileSync(join(styles, name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const colors = read("colors.css");
const base = declarations(rule(read("styles.css"), ":root {\n    --paper-border-radius:"));
const derived = declarations(rule(read("derived.css"), ":where(:root"));
// the forced dark theme leaves out what only the system's dark one sets, so both are read
const dark = rule(colors, "(prefers-color-scheme: dark)");
const theme = (name: "light" | "dark"): Tokens =>
    new Map([
        ...base,
        ...declarations(rule(colors, ":root {")),
        ...(name === "dark" ? declarations(dark) : []),
        ...declarations(rule(colors, `[data-paperui-theme="${name}"]`)),
        ...derived,
    ]);

const resolve = (tokens: Tokens, value: string): string =>
    value.replace(/var\(--paper-([\w-]+)\)/g, (_, name: string) => {
        const found = tokens.get(name);
        if (found === undefined) throw new Error(`--paper-${name} is not defined`);
        return resolve(tokens, found);
    });

type Rgba = [number, number, number, number];
const NAMED: Record<string, Rgba> = { black: [0, 0, 0, 1], white: [255, 255, 255, 1], transparent: [0, 0, 0, 0] };

function color(text: string): Rgba | undefined {
    if (NAMED[text]) return NAMED[text];
    const hex = /^#([0-9a-f]{6})$/i.exec(text);
    if (hex) return [0, 2, 4].map((at) => Number.parseInt(hex[1]!.slice(at, at + 2), 16)).concat(1) as Rgba;
    const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(text);
    if (rgba) return rgba.slice(1).map(Number) as Rgba;
    const mix = /^color-mix\(in srgb, (\S+)(?: (\d+)%)?, (\S+)(?: (\d+)%)?\)$/.exec(text);
    if (!mix) return undefined;
    const [a, b] = [color(mix[1]!), color(mix[3]!)];
    if (!a || !b) return undefined;
    const share = mix[2] ? Number(mix[2]) / 100 : 1 - Number(mix[4]) / 100;
    const alpha = a[3] * share + b[3] * (1 - share);
    const channel = (at: number) => (alpha === 0 ? 0 : Math.round((a[at]! * a[3] * share + b[at]! * b[3] * (1 - share)) / alpha));
    return [channel(0), channel(1), channel(2), alpha];
}

function px(text: string): number | undefined {
    const sum = text.replaceAll("calc", "").replaceAll("px", "");
    if (!/^[\d.\s()+*/-]+$/.test(sum) || !/\d/.test(sum)) return undefined;
    const value = Number(new Function(`return ${sum}`)());
    return Number.isFinite(value) ? value : undefined;
}

const float = (value: number) => (Number.isInteger(value) ? `${value}.0` : String(Number(value.toFixed(4))));

function tokens(): string {
    const [light, dark] = [theme("light"), theme("dark")];
    const colorNames = types.paperColors.concat("brand-deep", "field", "scrim", "selection", ...types.paperRoles.filter((r) => r !== "brand").map((r) => `${r}-deep`) as never);
    const constant = (values: Tokens, name: string) => {
        const found = color(resolve(values, `var(--paper-${name})`));
        if (!found) throw new Error(`--paper-${name} is not a color`);
        const [r, g, b, a] = found;
        const rgb = [r, g, b].map((part) => part.toString(16).padStart(2, "0")).join("");
        return `        ${snake(name)}: ui.Color.from_rgb(0x${rgb}, ${float(a)})`;
    };
    const themeOf = (values: Tokens, dark: boolean) => `    Theme {\n        dark: ${dark}\n${colorNames.map((name) => constant(values, name)).join("\n")}\n    }\n`;
    const sizes = [...new Set([...base.keys(), ...derived.keys()])].filter((name) => !name.startsWith("font-family")).flatMap((name) => {
        const value = px(resolve(light, light.get(name)!));
        return value === undefined ? [] : [`pub const ${snake(name).toUpperCase()}: f32 = ${float(value)}`];
    });
    const presets = types.textPresets.map((name) => `        .${pascal(name)} => (${PRESETS[name].size}, ${PRESETS[name].weight})`);
    return `${NOTICE}/// PaperUI's tokens.
namespace paperui

@derive(Copy)
pub struct Theme {
    dark: bool
${colorNames.map((name) => `    ${snake(name)}: ui.Color`).join("\n")}
}

pub fn Theme.light() -> Theme {
${themeOf(light, false)}}

pub fn Theme.dark() -> Theme {
${themeOf(dark, true)}}

/// The value of a color a prop names.
pub fn Theme.color(t: Theme, name: paper.PaperColor) -> ui.Color {
    match name {
${types.paperColors.map((name) => `        .${pascal(name)} => t.${snake(name)}`).join("\n")}
    }
}

/// A preset's text size and weight.
pub fn preset(name: paper.PaperTextPreset) -> (u8, u16) {
    match name {
${presets.join("\n")}
    }
}

${sizes.join("\n")}
`;
}

writeFileSync(join(blood, "paper/names.blood"), names());
writeFileSync(join(blood, "paperui/tokens.blood"), tokens());
