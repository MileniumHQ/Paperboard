// Writes what the native app takes from PaperUI: the names its props accept and the values of its
// tokens. Run it after changing either one there: `bun scripts/dev/paperui.ts`.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as types from "../../packages/paperui/src/types";
import { PRESETS } from "../../packages/paperui/src/components/PaperText/style";

const packages = join(import.meta.dir, "../../packages");
const styles = join(packages, "paperui/src/styles");
const NOTICE = "//! Written by scripts/dev/paperui.ts from packages/paperui. Don't edit it here.\n\n";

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

// the value a prop has when it's left out
const DEFAULTS: Record<string, string> = { LoaderStatus: "indeterminate", PaperTextPreset: "text" };

function names(): string {
    const enums = Object.entries(ENUMS).map(([name, values]) => {
        const standard = DEFAULTS[name] ?? values[0];
        const variants = values.map(
            (value) => `${value === standard ? "    #[default]\n" : ""}    #[serde(rename = "${value}")]\n    ${pascal(value)},\n`,
        );
        return `#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]\npub enum ${name} {\n${variants.join("")}}\n`;
    });
    return `${NOTICE}use serde::{Deserialize, Serialize};\n\n${enums.join("\n")}`;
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
const motion = declarations(rule(read("../motion/motion.css"), ":root {"));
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
    const deep = types.paperRoles.filter((role) => role !== "brand").map((role) => `${role}-deep`);
    const colorNames: string[] = [...types.paperColors, "brand-deep", "field", "scrim", "selection", ...deep];
    const constant = (values: Tokens, name: string) => {
        const found = color(resolve(values, `var(--paper-${name})`));
        if (!found) throw new Error(`--paper-${name} is not a color`);
        const hex = [...found.slice(0, 3), Math.round(found[3] * 255)].map((part) => part.toString(16).padStart(2, "0")).join("");
        return `        ${snake(name)}: rgba(0x${hex}),`;
    };
    const themeOf = (values: Tokens, dark: boolean) => `Theme {\n        dark: ${dark},\n${colorNames.map((name) => constant(values, name)).join("\n")}\n    }`;
    const sizes = [...new Set([...base.keys(), ...derived.keys()])].filter((name) => !name.startsWith("font-family")).flatMap((name) => {
        const value = px(resolve(light, light.get(name)!));
        return value === undefined ? [] : [`pub const ${snake(name).toUpperCase()}: f32 = ${float(value)};`];
    });
    const times = [...motion].flatMap(([name, value]) => {
        const [time, ease] = [/^([\d.]+)s$/.exec(value), /^cubic-bezier\((.+)\)$/.exec(value)];
        if (time) return [`pub const ${snake(name).toUpperCase()}: Duration = Duration::from_millis(${Math.round(Number(time[1]) * 1000)});`];
        return ease ? [`pub const ${snake(name).toUpperCase()}: Ease = Ease(${ease[1]!.split(",").map((part) => float(Number(part))).join(", ")});`] : [];
    });
    const presets = types.textPresets.map((name) => `        PaperTextPreset::${pascal(name)} => (${PRESETS[name].size}, ${float(PRESETS[name].weight)}),`);
    return `${NOTICE}use std::time::Duration;

use gpui::{Rgba, rgba};
use paper::{PaperColor, PaperTextPreset};

use crate::motion::Ease;

#[derive(Clone, Copy, Debug)]
pub struct Theme {
    pub dark: bool,
${colorNames.map((name) => `    pub ${snake(name)}: Rgba,`).join("\n")}
}

pub fn light() -> Theme {
    ${themeOf(light, false)}
}

pub fn dark() -> Theme {
    ${themeOf(dark, true)}
}

impl Theme {
    /// Every color as it would look without its color, like \`grayscale(1)\` in a browser.
    pub fn grayed(&self) -> Self {
        let gray = |own: Rgba| {
            let level = own.r * 0.2126 + own.g * 0.7152 + own.b * 0.0722;
            Rgba { r: level, g: level, b: level, a: own.a }
        };
        Self {
            dark: self.dark,
${colorNames.map((name) => `            ${snake(name)}: gray(self.${snake(name)}),`).join("\n")}
        }
    }

    /// The value of a color a prop names.
    pub fn color(&self, name: PaperColor) -> Rgba {
        match name {
${types.paperColors.map((name) => `            PaperColor::${pascal(name)} => self.${snake(name)},`).join("\n")}
        }
    }
}

/// A preset's text size step and weight.
pub fn preset(name: PaperTextPreset) -> (u8, f32) {
    match name {
${presets.join("\n")}
    }
}

/// The text sizes, by step.
pub const TEXT_SIZES: [f32; ${types.textSizes.length}] = [${types.textSizes.map((step) => float(px(light.get(`text-size-${step}`)!)!)).join(", ")}];

${sizes.join("\n")}

${times.join("\n")}
`;
}

writeFileSync(join(packages, "paper/src/names.rs"), names());
writeFileSync(join(packages, "paperui-native/src/tokens.rs"), tokens());
