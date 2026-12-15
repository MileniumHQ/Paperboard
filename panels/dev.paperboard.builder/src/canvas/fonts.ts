// Google Fonts on a page: only the families its style names, loaded from
// Google's service (the manifest's "fonts" endpoint) when a page shows them.
//
// A panel's pages may fetch() any https URL, but may only use fonts of its
// own, so a stylesheet link can't bring them: the page fetches Google's CSS,
// then the font files it names, and adds each to document.fonts as a
// FontFace made from the file's bytes. Only names on Builder's own list
// (lib/fonts.ts) are ever asked for, and only https font files are fetched.
import { endpointsApi } from "@mileniumhq/paperapi";
import { showError } from "@mileniumhq/paperui";
import { t } from "../lang";
import { GOOGLE_FONTS, googleFont, type GoogleFont } from "../lib/fonts";
import { PANEL_ID } from "../lib/contract";

/** The scripts a page's fonts load: Latin, enough for English, Spanish and French. */
const SUBSETS = new Set(["latin", "latin-ext"]);

const GENERIC = { sans: "sans-serif", serif: "serif", display: "sans-serif", handwriting: "cursive", mono: "monospace" } as const;

function fontOf(family: string): GoogleFont {
    const font = googleFont(family);
    if (!font) throw new Error(`"${family}" isn't one of Builder's fonts`);
    return font;
}

/** The family with a generic family after it, as a font-family value. */
export const fontStack = (family: string): string => `"${family}", ${GENERIC[fontOf(family).category]}`;

/** The family the picker draws a font's name in: only the letters of the names. */
export const previewStack = (family: string): string => `"${family} Preview", ${GENERIC[fontOf(family).category]}`;

interface Face {
    family: string;
    weight: string;
    style: string;
    unicodeRange?: string;
    url: string;
}

/** The @font-face rules of Google's CSS; only the subsets in `subsets`, by the comment before each, or all when undefined. */
function readFaces(css: string, subsets: Set<string> | undefined): Face[] {
    const faces: Face[] = [];
    for (const [, subset, body] of css.matchAll(/(?:\/\*\s*([\w-]+)\s*\*\/\s*)?@font-face\s*{([^}]*)}/g)) {
        if (subsets && (!subset || !subsets.has(subset))) continue;
        const property = (name: string) => body.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();
        const family = property("font-family")?.replace(/^['"]|['"]$/g, "");
        const url = body.match(/src:\s*url\(([^)]+)\)/)?.[1].replace(/^['"]|['"]$/g, "");
        if (!family || !url?.startsWith("https://")) throw new Error("Google Fonts answered with a font Builder can't use");
        faces.push({ family, weight: property("font-weight") ?? "400", style: property("font-style") ?? "normal", unicodeRange: property("unicode-range"), url });
    }
    if (!faces.length) throw new Error("Google Fonts answered with no fonts");
    return faces;
}

async function fetchOk(url: string): Promise<Response> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Google Fonts answered ${response.status}`);
    return response;
}

/** Adds the fonts of Google's CSS for `query`, each under the name `as` gives its family. */
async function load(query: string, subsets: Set<string> | undefined, as: (family: string) => string): Promise<void> {
    const base = await endpointsApi.get("fonts", PANEL_ID);
    const css = await (await fetchOk(`${base}/css2?${query}&display=swap`)).text();
    const faces = await Promise.all(
        readFaces(css, subsets).map(async (face) => {
            // only families Builder asked for: Google names each face by the family it was asked
            fontOf(face.family);
            const bytes = await (await fetchOk(face.url)).arrayBuffer();
            const font = new FontFace(as(face.family), bytes, { weight: face.weight, style: face.style, unicodeRange: face.unicodeRange, display: "swap" });
            return font.load();
        }),
    );
    for (const face of faces) document.fonts.add(face);
}

const familyParam = (family: string) => encodeURIComponent(family).replace(/%20/g, "+");

/** The weights a family is drawn in, as Google's css2 API spells them: a static font's own, a variable font's range. */
function weightAxis(font: GoogleFont): string {
    const { weights } = font;
    return "from" in weights ? `${weights.from}..${weights.to}` : weights.join(";");
}

/** The one weight a font's name is shown in: regular, or the nearest it has. */
function regular(font: GoogleFont): number {
    const { weights } = font;
    if ("from" in weights) return Math.min(Math.max(400, weights.from), weights.to);
    return weights.reduce((best, weight) => (Math.abs(weight - 400) < Math.abs(best - 400) ? weight : best));
}

const loads = new Map<string, Promise<void>>();

/**
 * Loads one of Builder's fonts for the pages, once however many show it.
 * A failure shows once, and the next page to ask tries again.
 */
export function ensureFont(family: string): void {
    const font = fontOf(family);
    if (loads.has(family)) return;
    const loading = load(`family=${familyParam(family)}:wght@${weightAxis(font)}`, SUBSETS, (name) => name);
    loads.set(family, loading);
    loading.catch((err) => {
        loads.delete(family);
        showError(t("styling.fontFailed", { family }), err);
    });
}

let previews: Promise<void> | undefined;

/**
 * Loads every font's name in its own font, for the picker: one request for
 * all of them, each with only the letters of the names. A failure shows
 * once, and the next time the picker opens tries again.
 */
export function ensureFontPreviews(): void {
    if (previews) return;
    const letters = [...new Set(GOOGLE_FONTS.map((font) => font.family).join(""))].join("");
    const families = GOOGLE_FONTS.map((font) => `family=${familyParam(font.family)}:wght@${regular(font)}`).join("&");
    previews = load(`${families}&text=${encodeURIComponent(letters)}`, undefined, (family) => `${family} Preview`);
    previews.catch((err) => {
        previews = undefined;
        showError(t("styling.previewsFailed"), err);
    });
}
