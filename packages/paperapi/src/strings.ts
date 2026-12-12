/**
 * The words a package shows people, kept out of its code in lang/en.jsonc
 * and its translations beside it (lang/es-419.jsonc, lang/fr-CA.jsonc), and
 * looked up by key, so they can be rewritten and translated in one place.
 * Each package makes its own `t` once:
 *
 *     /// <reference types="@mileniumhq/paperapi/jsonc" />
 *     import en from "../lang/en.jsonc";
 *     import es from "../lang/es-419.jsonc";
 *     import fr from "../lang/fr-CA.jsonc";
 *     export const t = createStrings({ en, "es-419": es, "fr-CA": fr });
 *
 *     t("preview.close")                          // "Close"
 *     t("table.showing", { shown: 3, total: 10 }) // "Showing 3 of 10 rows"
 *     t("drive.files", { count: 1 })              // "1 file", from { "one": …, "other": … }
 *
 * A string is looked up in the language Paperboard shows (currentLanguage),
 * and in English when that language's file doesn't have it. Plural forms
 * follow the language the string was found in, and numbers the one shown.
 *
 * Keys are written out whole at each call, never built, so the gate can
 * match every call to the file (scripts/gate/check-strings.ts).
 */

export type StringTree = { [key: string]: string | StringTree };
export type StringValue = string | number;

/** The languages Paperboard is written in, by their BCP 47 tag, each named in itself. */
export const LANGUAGES = {
    en: "English",
    "es-419": "Español",
    "fr-CA": "Français",
} as const;
export type Language = keyof typeof LANGUAGES;

const PLURAL_FORMS = new Set(["zero", "one", "two", "few", "many", "other"]);

export function isLanguage(value: unknown): value is Language {
    return typeof value === "string" && Object.hasOwn(LANGUAGES, value);
}

/**
 * The language closest to a list of preferred ones, such as a system's or a
 * browser's (`navigator.languages`): the first whose language Paperboard has,
 * any region of it, and English when none is.
 */
export function languageFor(preferred: readonly string[]): Language {
    for (const tag of preferred) {
        if (isLanguage(tag)) return tag;
        const base = tag.toLowerCase().split(/[-_]/)[0];
        const match = (Object.keys(LANGUAGES) as Language[]).find((language) => language.split("-")[0] === base);
        if (match) return match;
    }
    return "en";
}

/**
 * Where it runs says the language: a page, the `lang` its host stamped on
 * the document before its scripts ran; a panel's service, PAPERBOARD_LANGUAGE,
 * which the daemon starts it with (and tells it again when it changes).
 * English otherwise, until the host calls setLanguage.
 */
function startingLanguage(): Language {
    // read off globalThis: this module also runs where there is no page (a service, Origami's worker)
    const page = (globalThis as { document?: { documentElement?: { lang?: string } } }).document?.documentElement?.lang;
    if (isLanguage(page)) return page;
    // a page has no process; a service does
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PAPERBOARD_LANGUAGE;
    return isLanguage(env) ? env : "en";
}

// one language for every copy of this module in a window or process: a
// library such as PaperUI bundles its own, and must show what the host set
const shared = ((globalThis as { paperboardLanguage?: { language: Language } }).paperboardLanguage ??= { language: startingLanguage() });

/** what the daemon sends its panels' services, `{ type, language }`, when the language changes */
export const LANGUAGE_MESSAGE = "paperboard:language";

/** The language Paperboard shows, for `t` and for Intl: `new Intl.DateTimeFormat(currentLanguage(), …)`. */
export function currentLanguage(): Language {
    return shared.language;
}

/** For a host (the app, the daemon, a service's runtime): the language to show from now on. */
export function setLanguage(next: Language): void {
    if (!isLanguage(next)) throw new Error(`Paperboard isn't written in "${String(next)}"`);
    shared.language = next;
}

/**
 * The text with its first letter a capital, the language's way: for a word
 * that starts a sentence or a label, such as a noun from another string.
 */
export function capitalize(text: string): string {
    const first = text.codePointAt(0);
    if (first === undefined) return text;
    const letter = String.fromCodePoint(first);
    return letter.toLocaleUpperCase(currentLanguage()) + text.slice(letter.length);
}

const pluralRules = new Map<Language, Intl.PluralRules>();
const numberFormats = new Map<Language, Intl.NumberFormat>();
const pluralsOf = (lang: Language) => pluralRules.get(lang) ?? pluralRules.set(lang, new Intl.PluralRules(lang)).get(lang)!;
const numbersOf = (lang: Language) => numberFormats.get(lang) ?? numberFormats.set(lang, new Intl.NumberFormat(lang)).get(lang)!;
const percentFormats = new Map<Language, Intl.NumberFormat>();
const percentsOf = (lang: Language) => percentFormats.get(lang) ?? percentFormats.set(lang, new Intl.NumberFormat(lang, { style: "percent", maximumFractionDigits: 0 })).get(lang)!;

/** A share (0.21) as the language writes it: "21%", "21 %"; a sliver above none is "<1%". */
export function formatPercent(fraction: number): string {
    const percents = percentsOf(currentLanguage());
    return fraction > 0 && fraction < 0.01 ? `<${percents.format(0.01)}` : percents.format(fraction);
}

export interface Translate {
    /** The string at `key`, its `{name}` gaps filled from `values`; numbers are written the language's way. */
    (key: string, values?: Record<string, StringValue>): string;
    /**
     * The string at `key` cut at its gaps, with each gap's value in its place:
     * for a sentence holding a link or a bold word, rendered as it is in JSX.
     */
    parts<V>(key: string, values: Record<string, V | StringValue>): (string | V)[];
}

/** A package's strings: English, which has every key, and the translations it has. */
export type PackageStrings = { en: StringTree } & { [L in Exclude<Language, "en">]?: StringTree };

export function createStrings(strings: PackageStrings): Translate {
    const lookup = (tree: StringTree | undefined, key: string): string | StringTree | undefined => {
        let node: string | StringTree | undefined = tree;
        for (const part of key.split(".")) node = typeof node === "object" ? node[part] : undefined;
        return node;
    };

    /** the string for the count, and the language it is in */
    function find(key: string, values: Record<string, unknown> | undefined): { text: string; lang: Language } {
        const language = currentLanguage();
        const translated = language === "en" ? undefined : lookup(strings[language], key);
        const lang: Language = translated === undefined ? "en" : language;
        const node = translated ?? lookup(strings.en, key);
        if (node === undefined) throw new Error(`No string "${key}" in lang/en.jsonc`);
        if (typeof node === "string") return { text: node, lang };
        const count = values?.count;
        if (typeof count !== "number" || typeof node.other !== "string" || !Object.keys(node).every((form) => PLURAL_FORMS.has(form))) {
            throw new Error(`"${key}" is a group of strings: name one inside it, or give a count for its plural forms`);
        }
        const form = node[pluralsOf(lang).select(count)];
        return { text: typeof form === "string" ? form : node.other, lang };
    }

    function parts<V>(key: string, values: Record<string, V | StringValue>): (string | V)[] {
        const { text } = find(key, values);
        return text.split(/\{(\w+)\}/).map((piece, i) => {
            if (i % 2 === 0) return piece;
            if (!(piece in values)) throw new Error(`"${key}" needs a value for {${piece}}`);
            const value = values[piece]!;
            return typeof value === "number" ? numbersOf(currentLanguage()).format(value) : value;
        });
    }

    const t = (key: string, values?: Record<string, StringValue>): string => (values ? parts(key, values).join("") : find(key, undefined).text);
    t.parts = parts;
    return t;
}
