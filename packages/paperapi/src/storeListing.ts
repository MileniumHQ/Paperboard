// Store listing: the optional `store` block of a panel manifest and the
// published form the registry serves to the panel library.
//
// One implementation for three callers: the publisher reads the manifest
// form and uploads the files it names, Origami validates the same form at
// the publish boundary and stores the published form, and the library
// parses the published form before rendering it. A listing is presentation
// only and grants nothing.
//
// Manifest form (paths are relative to the panel root, under store/):
//   "store": {
//     "about": "./store/about.md",
//     "screenshots": [{ "light": "./store/1-light.png", "dark": "./store/1-dark.png", "alt": "Chat" }],
//     "services": [{ "name": "Ollama", "detail": "Downloading models" }],
//     "credits": [{ "name": "Discord.js", "detail": "Providing the backend engine" }],
//     "requirements": [{ "name": "RAM", "detail": "16 GB" }],
//     "languages": {
//       "fr-CA": {
//         "description": "Clavarder avec des modèles sur votre ordinateur",
//         "about": "./store/fr-CA/about.md",
//         "screenshots": [{ "light": "./store/fr-CA/1-light.png", "dark": "./store/fr-CA/1-dark.png", "alt": "Clavardage" }],
//         "services": [{ "name": "Ollama", "detail": "Téléchargement des modèles" }]
//       }
//     }
//   }
//
// A language says the listing again in its own words and pictures: each
// table and the screenshots have as many entries as English, in the same
// order. What a language leaves out shows in English.
//
// store/ is never packed into the install archive: screenshots are
// registry media, not something every install should carry.

import { isLanguage, LANGUAGES, type Language } from "./strings";

export const STORE_MAX_SCREENSHOTS = 8;
export const STORE_MAX_ABOUT_BYTES = 32 * 1024;
export const STORE_MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;
const MAX_ROW_NAME = 48;
const MAX_ROW_DETAIL = 160;
const MAX_ALT = 120;
const MAX_URL = 1024;
const MAX_DESCRIPTION = 160;

export const STORE_TABLES = ["services", "credits", "requirements"] as const;
export type StoreTable = (typeof STORE_TABLES)[number];

export const STORE_IMAGE_TYPES: Record<string, string> = {
    png: "image/png",
    webp: "image/webp",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
};

export interface StoreRow {
    name: string;
    detail: string;
}

/** A language a listing is translated into: every one Paperboard has but English, which the listing itself is in. */
export type StoreLanguage = Exclude<Language, "en">;

export interface StoreScreenshot {
    light: string;
    dark?: string;
    alt?: string;
}

/** A listing in another language: the panel's description, and what it says differently from English. */
export interface StoreTranslation {
    description?: string;
    about?: string;
    screenshots?: StoreScreenshot[];
    services?: StoreRow[];
    credits?: StoreRow[];
    requirements?: StoreRow[];
}

/** The manifest's `store` block: file paths, validated. */
export interface StoreManifest {
    about?: string;
    screenshots: StoreScreenshot[];
    services: StoreRow[];
    credits: StoreRow[];
    requirements: StoreRow[];
    languages: Partial<Record<StoreLanguage, StoreTranslation>>;
}

/** What the registry publishes: markdown text and hosted image URLs. */
export interface StoreListing {
    about?: string;
    screenshots: StoreScreenshot[];
    services: StoreRow[];
    credits: StoreRow[];
    requirements: StoreRow[];
    languages?: Partial<Record<StoreLanguage, StoreTranslation>>;
}

export function isStoreLanguage(value: unknown): value is StoreLanguage {
    return isLanguage(value) && value !== "en";
}

const STORE_PATH = /^(?:\.\/)?store\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

function isObject(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Lowercase image extension of a store path, or null when not an allowed image. */
export function storeImageExtension(file: string): string | null {
    const ext = file.split(".").pop()?.toLowerCase() ?? "";
    return STORE_IMAGE_TYPES[ext] ? ext : null;
}

function storePath(v: unknown, field: string, image: boolean): string {
    if (typeof v !== "string" || !STORE_PATH.test(v) || v.split("/").includes("..")) {
        throw new Error(`store.${field} must be a relative path inside store/`);
    }
    if (image && !storeImageExtension(v)) {
        throw new Error(`store.${field} must be a .png, .webp or .jpg image`);
    }
    if (!image && !v.toLowerCase().endsWith(".md")) {
        throw new Error(`store.${field} must be a .md file`);
    }
    return v;
}

function text(v: unknown, max: number): string | null {
    if (typeof v !== "string") return null;
    const trimmed = v.trim();
    if (!trimmed || trimmed.length > max) return null;
    return trimmed;
}

function strictRows(raw: unknown, table: string): StoreRow[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw new Error(`store.${table} must be an array`);
    return raw.map((row, i) => {
        const name = isObject(row) ? text(row.name, MAX_ROW_NAME) : null;
        const detail = isObject(row) ? text(row.detail, MAX_ROW_DETAIL) : null;
        if (!name || !detail) {
            throw new Error(
                `store.${table}[${i}] needs a name (max ${MAX_ROW_NAME}) and a detail (max ${MAX_ROW_DETAIL})`,
            );
        }
        return { name, detail };
    });
}

function strictScreenshots(raw: unknown, field: string): StoreScreenshot[] {
    const shots = raw ?? [];
    if (!Array.isArray(shots)) throw new Error(`store.${field} must be an array`);
    if (shots.length > STORE_MAX_SCREENSHOTS) {
        throw new Error(`store.${field} has more than ${STORE_MAX_SCREENSHOTS} entries`);
    }
    return shots.map((shot, i): StoreScreenshot => {
        if (!isObject(shot)) throw new Error(`store.${field}[${i}] must be an object`);
        const out: StoreScreenshot = {
            light: storePath(shot.light, `${field}[${i}].light`, true),
        };
        if (shot.dark !== undefined) {
            out.dark = storePath(shot.dark, `${field}[${i}].dark`, true);
        }
        if (shot.alt !== undefined) {
            const alt = text(shot.alt, MAX_ALT);
            if (!alt) throw new Error(`store.${field}[${i}].alt must be 1-${MAX_ALT} characters`);
            out.alt = alt;
        }
        return out;
    });
}

// A language's tables and screenshots line up with English's, entry by entry.
function strictTranslation(raw: unknown, language: string, english: Omit<StoreManifest, "languages">): StoreTranslation {
    const field = `languages.${language}`;
    if (!isObject(raw)) throw new Error(`store.${field} must be an object`);
    const out: StoreTranslation = {};
    if (raw.description !== undefined) {
        const description = text(raw.description, MAX_DESCRIPTION);
        if (!description) throw new Error(`store.${field}.description must be 1-${MAX_DESCRIPTION} characters`);
        out.description = description;
    }
    if (raw.about !== undefined) {
        if (!english.about) throw new Error(`store.${field}.about translates an about the listing doesn't have`);
        out.about = storePath(raw.about, `${field}.about`, false);
    }
    if (raw.screenshots !== undefined) {
        const shots = strictScreenshots(raw.screenshots, `${field}.screenshots`);
        if (shots.length !== english.screenshots.length) {
            throw new Error(`store.${field}.screenshots has ${shots.length} entries; store.screenshots has ${english.screenshots.length}`);
        }
        out.screenshots = shots;
    }
    for (const table of STORE_TABLES) {
        if (raw[table] === undefined) continue;
        const rows = strictRows(raw[table], `${field}.${table}`);
        if (rows.length !== english[table].length) {
            throw new Error(`store.${field}.${table} has ${rows.length} rows; store.${table} has ${english[table].length}`);
        }
        out[table] = rows;
    }
    return out;
}

/**
 * Validates a manifest `store` block. Throws on anything malformed: a
 * listing is published once and read by every library visitor, so the
 * publish refuses rather than silently dropping rows. Absent means no
 * listing (null).
 */
export function parseStoreManifest(raw: unknown): StoreManifest | null {
    if (raw === undefined) return null;
    if (!isObject(raw)) throw new Error("store must be an object");

    const english: Omit<StoreManifest, "languages"> = {
        screenshots: strictScreenshots(raw.screenshots, "screenshots"),
        services: strictRows(raw.services, "services"),
        credits: strictRows(raw.credits, "credits"),
        requirements: strictRows(raw.requirements, "requirements"),
    };
    if (raw.about !== undefined) english.about = storePath(raw.about, "about", false);

    const languages: StoreManifest["languages"] = {};
    if (raw.languages !== undefined) {
        if (!isObject(raw.languages)) throw new Error("store.languages must be an object");
        for (const [language, translation] of Object.entries(raw.languages)) {
            if (!isStoreLanguage(language)) {
                throw new Error(`store.languages.${language}: a listing is translated into ${Object.keys(LANGUAGES).filter(isStoreLanguage).join(" or ")}`);
            }
            languages[language] = strictTranslation(translation, language, english);
        }
    }
    return { ...english, languages };
}

function lenientRows(raw: unknown): StoreRow[] {
    if (!Array.isArray(raw)) return [];
    const rows: StoreRow[] = [];
    for (const row of raw) {
        if (!isObject(row)) continue;
        const name = text(row.name, MAX_ROW_NAME);
        const detail = text(row.detail, MAX_ROW_DETAIL);
        if (name && detail) rows.push({ name, detail });
    }
    return rows;
}

// An injected image: base64 raster bytes only. SVG is excluded because a
// data: SVG is a document, not a picture of one.
const DATA_IMAGE = /^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_DATA_IMAGE = Math.ceil((STORE_MAX_SCREENSHOT_BYTES * 4) / 3) + 64;

export function isDataImage(v: unknown): v is string {
    return typeof v === "string" && v.length <= MAX_DATA_IMAGE && DATA_IMAGE.test(v);
}

function imageUrl(v: unknown, allowDataImages: boolean): string | null {
    if (allowDataImages && isDataImage(v)) return v;
    return httpUrl(v);
}

function httpUrl(v: unknown): string | null {
    if (typeof v !== "string" || v.length > MAX_URL) return null;
    // same-origin relative paths or absolute http(s); nothing else renders
    if (v.startsWith("/") && !v.startsWith("//")) return v;
    try {
        const url = new URL(v);
        return url.protocol === "https:" || url.protocol === "http:" ? v : null;
    } catch (err) {
        console.debug("[storeListing] dropping unparseable media URL:", String(err));
        return null;
    }
}

/**
 * Parses a published listing for rendering. The library holds no authority,
 * so it drops what it cannot render instead of failing the whole page.
 * Returns null when the record carries no listing at all.
 */
export function parseStoreListing(
    raw: unknown,
    options: { allowDataImages?: boolean } = {},
): StoreListing | null {
    const allowData = options.allowDataImages === true;
    if (!isObject(raw)) return null;
    const listing: StoreListing = {
        screenshots: lenientScreenshots(raw.screenshots, allowData),
        services: lenientRows(raw.services),
        credits: lenientRows(raw.credits),
        requirements: lenientRows(raw.requirements),
    };
    const about = lenientAbout(raw.about);
    if (about) listing.about = about;
    if (isObject(raw.languages)) {
        const languages: NonNullable<StoreListing["languages"]> = {};
        for (const [language, translation] of Object.entries(raw.languages)) {
            if (!isStoreLanguage(language) || !isObject(translation)) continue;
            const out: StoreTranslation = {};
            const description = text(translation.description, MAX_DESCRIPTION);
            if (description) out.description = description;
            const translatedAbout = lenientAbout(translation.about);
            if (translatedAbout) out.about = translatedAbout;
            if (Array.isArray(translation.screenshots)) out.screenshots = lenientScreenshots(translation.screenshots, allowData);
            for (const table of STORE_TABLES) {
                if (Array.isArray(translation[table])) out[table] = lenientRows(translation[table]);
            }
            languages[language] = out;
        }
        listing.languages = languages;
    }
    return listing;
}

function lenientScreenshots(raw: unknown, allowData: boolean): StoreScreenshot[] {
    const screenshots: StoreScreenshot[] = [];
    if (!Array.isArray(raw)) return screenshots;
    for (const shot of raw.slice(0, STORE_MAX_SCREENSHOTS)) {
        if (!isObject(shot)) continue;
        const light = imageUrl(shot.light, allowData);
        if (!light) continue;
        const out: StoreScreenshot = { light };
        const dark = imageUrl(shot.dark, allowData);
        if (dark) out.dark = dark;
        const alt = text(shot.alt, MAX_ALT);
        if (alt) out.alt = alt;
        screenshots.push(out);
    }
    return screenshots;
}

function lenientAbout(raw: unknown): string | undefined {
    return typeof raw === "string" && raw.trim() ? raw.slice(0, STORE_MAX_ABOUT_BYTES) : undefined;
}

/**
 * A listing as a language shows it: its translation's about, screenshots
 * and tables where it has them, English's elsewhere.
 */
export function storeListingIn(listing: StoreListing, language: Language): StoreListing {
    const translation = language === "en" ? undefined : listing.languages?.[language];
    const { languages: _languages, ...english } = listing;
    if (!translation) return english;
    const { description: _description, ...words } = translation;
    return { ...english, ...words };
}

/** A panel's description as a language shows it: its listing's translation, or the panel's own. */
export function storeDescriptionIn(listing: StoreListing | undefined, description: string | undefined, language: Language): string | undefined {
    return (language === "en" ? undefined : listing?.languages?.[language]?.description) ?? description;
}

/** Multipart field name for one screenshot file at publish: English's, or a language's. */
export function storeScreenshotField(index: number, theme: "light" | "dark", language?: StoreLanguage): string {
    return language ? `screenshot-${language}-${index}-${theme}` : `screenshot-${index}-${theme}`;
}

// ─── Store files ─────────────────────────────────────────────────────────────
//
// The files a manifest `store` block names, read under their caps. The
// publisher turns them into upload parts and Paperboard into data URLs for
// installed panels; both read them here, so a cap or a field is added once.
// `read` resolves a manifest path against the panel root; a missing file
// rejects.

export type StoreFileReader = (path: string) => Uint8Array | Promise<Uint8Array>;

export interface StoreImageFile {
    path: string;
    type: string;
    bytes: Uint8Array;
}

export interface StoreScreenshotFiles {
    light: StoreImageFile;
    dark?: StoreImageFile;
    alt?: string;
}

/** A translation with its files read. */
export interface StoreTranslationFiles extends Omit<StoreTranslation, "screenshots"> {
    screenshots?: StoreScreenshotFiles[];
}

/** A store block with its files read: about text and screenshot bytes. */
export interface StoreFiles {
    about?: string;
    screenshots: StoreScreenshotFiles[];
    services: StoreRow[];
    credits: StoreRow[];
    requirements: StoreRow[];
    languages: Partial<Record<StoreLanguage, StoreTranslationFiles>>;
}

async function readCapped(read: StoreFileReader, path: string, cap: number): Promise<Uint8Array> {
    const bytes = await read(path);
    if (bytes.byteLength > cap) throw new Error(`${path} is over the ${cap}-byte cap`);
    return bytes;
}

async function readStoreImage(read: StoreFileReader, path: string): Promise<StoreImageFile> {
    const bytes = await readCapped(read, path, STORE_MAX_SCREENSHOT_BYTES);
    return { path, type: STORE_IMAGE_TYPES[storeImageExtension(path)!]!, bytes };
}

async function readScreenshots(read: StoreFileReader, shots: StoreScreenshot[]): Promise<StoreScreenshotFiles[]> {
    const out: StoreScreenshotFiles[] = [];
    for (const shot of shots) {
        out.push({
            light: await readStoreImage(read, shot.light),
            ...(shot.dark ? { dark: await readStoreImage(read, shot.dark) } : {}),
            ...(shot.alt ? { alt: shot.alt } : {}),
        });
    }
    return out;
}

async function readAbout(read: StoreFileReader, path: string): Promise<string> {
    return new TextDecoder().decode(await readCapped(read, path, STORE_MAX_ABOUT_BYTES));
}

/**
 * Validates a manifest `store` block and reads every file it names under
 * its cap, for English and each of `languages` the listing is translated
 * into (all of them unless named). Absent means no listing (null);
 * anything malformed, missing or over a cap rejects.
 */
export async function readStoreFiles(
    raw: unknown,
    read: StoreFileReader,
    languages?: readonly StoreLanguage[],
): Promise<StoreFiles | null> {
    const store = parseStoreManifest(raw);
    if (!store) return null;
    const files: StoreFiles = {
        screenshots: await readScreenshots(read, store.screenshots),
        services: store.services,
        credits: store.credits,
        requirements: store.requirements,
        languages: {},
    };
    if (store.about) files.about = await readAbout(read, store.about);
    for (const [language, translation] of Object.entries(store.languages) as [StoreLanguage, StoreTranslation][]) {
        if (languages && !languages.includes(language)) continue;
        const { about, screenshots, ...words } = translation;
        files.languages[language] = {
            ...words,
            ...(about ? { about: await readAbout(read, about) } : {}),
            ...(screenshots ? { screenshots: await readScreenshots(read, screenshots) } : {}),
        };
    }
    return files;
}

// ─── Installed-panel media ───────────────────────────────────────────────────
//
// A panel the registry does not list (a dev link, a direct install) still
// gets a library page: Paperboard reads its own manifest and store/ files
// and hands them to the library as data URLs, because the library's origin
// cannot address panel:// assets. `read` resolves a path inside the panel
// directory; the one shared parser above validates what it names.

export const INSTALLED_ICON_MAX_BYTES = 1024 * 1024;

export interface InstalledPanelMedia {
    icon?: string;
    store?: StoreListing;
}

function toBase64(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
}

/**
 * Loads an installed panel's icon and (when `full`) its store listing,
 * with the translation into `language` when there is one: the others'
 * pictures aren't read. A manifest that declares no listing yields just the icon. A listing that
 * is malformed or names a missing file rejects: the caller reports that
 * as unavailable instead of rendering half a page.
 */
export async function loadInstalledPanelMedia(
    read: (path: string) => Promise<Uint8Array>,
    full: boolean,
    language: Language,
): Promise<InstalledPanelMedia> {
    const manifest = JSON.parse(new TextDecoder().decode(await read("manifest.json")));
    const media: InstalledPanelMedia = {};

    const iconPath = typeof manifest?.icon === "string" ? manifest.icon : null;
    const iconExt = iconPath?.split(".").pop()?.toLowerCase() ?? "";
    if (iconPath && STORE_IMAGE_TYPES[iconExt] && !iconPath.split(/[\\/]/).includes("..")) {
        const bytes = await readCapped(read, iconPath, INSTALLED_ICON_MAX_BYTES);
        media.icon = `data:${STORE_IMAGE_TYPES[iconExt]};base64,${toBase64(bytes)}`;
    }

    if (!full) return media;
    const files = await readStoreFiles(manifest?.store, read, isStoreLanguage(language) ? [language] : []);
    if (!files) return media;

    const dataUrl = (file: StoreImageFile) => `data:${file.type};base64,${toBase64(file.bytes)}`;
    const screenshots = (shots: StoreScreenshotFiles[]): StoreScreenshot[] =>
        shots.map((shot) => ({
            light: dataUrl(shot.light),
            ...(shot.dark ? { dark: dataUrl(shot.dark) } : {}),
            ...(shot.alt ? { alt: shot.alt } : {}),
        }));
    const languages: NonNullable<StoreListing["languages"]> = {};
    for (const [code, translation] of Object.entries(files.languages) as [StoreLanguage, StoreTranslationFiles][]) {
        const { screenshots: shots, ...words } = translation;
        languages[code] = { ...words, ...(shots ? { screenshots: screenshots(shots) } : {}) };
    }
    media.store = { ...files, screenshots: screenshots(files.screenshots), languages };
    return media;
}
