#!/usr/bin/env bun
// Keeps a package's words in its lang/en.jsonc (packages/paperapi/src/strings.ts).
// Usage: bun scripts/gate/check-strings.ts <package dir>...
// Prints `path:line: <rule>: <why>` per hit and exits 1 on any hit, 0 when
// clean, 2 when the scan could not run.
//
// Rules:
//  missing-string   t("key") or t.parts("key") names no string in lang/en.jsonc
//  built-key        a key that isn't written out whole, so it can't be checked
//  unused-string    a string in lang/en.jsonc no code names
//  hard-coded-text  words written straight into JSX, as text or as an
//                   attribute such as title="…", instead of t("…")
//  no-language      a date or number written with no locale, undefined or
//                   a fixed one ("en"), so it doesn't follow the language
//                   Paperboard shows: pass currentLanguage()
//  translation      a lang/<language>.jsonc that isn't a whole translation of
//                   lang/en.jsonc: every language Paperboard has is there,
//                   with the same keys, the same {gaps}, and the plural forms
//                   its language uses
//  stale-translation a string whose English changed, or that is new, since
//                   lang/stamps.jsonc says it was translated: translate it,
//                   then bun run strings:stamp
// A panel's manifest words (its description, translated in languages, and
// its store listing, translated in store.languages) are held to translation
// and stale-translation too, as "manifest.…". Its name and its widgets' words
// may stay in English: once one language translates one, every language does.
// A deliberate exception, such as a code sample, carries `strings: <reason>`
// in a comment on its line or the line above.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import type * as TS from "typescript";
import { LANGUAGES, type Language, type StringTree } from "../../packages/paperapi/src/strings";
import { parseJsonc } from "../../packages/paperapi/src/vite";
import { validatePanelLanguages, type PanelLanguage, type PanelLanguages } from "../../packages/paperapi/src/panelLanguages";
import { validateWidgetDeclarations, type WidgetDeclaration } from "../../packages/paperapi/src/widgetManifest";
import { parseStoreManifest, STORE_TABLES, type StoreRow, type StoreScreenshot, type StoreTable } from "../../packages/paperapi/src/storeListing";

const ROOT = join(import.meta.dir, "..", "..");
let ts: typeof TS;
try {
    ts = createRequire(join(ROOT, "packages/paperui/package.json"))("typescript");
} catch (err) {
    console.error(`FAIL: could not load typescript from packages/paperui (${String(err)}); run bun install`);
    process.exit(2);
}

// tests write made-up words into their fixtures
const SKIP_DIRS = new Set(["node_modules", "dist", "out", "build", "release", "coverage", "vendor", "lang", "test", "tests", "__tests__"]);
const PLURAL_FORMS = new Set(["zero", "one", "two", "few", "many", "other"]);
// attributes that hold code, not words
const CODE_ATTRIBUTES = new Set(["class", "classList", "id", "href", "src", "style", "type", "role", "name", "icon", "variant", "size", "for", "key", "value", "d", "viewBox", "fill", "stroke", "target", "rel", "accept", "autocomplete", "inputMode", "lang", "dir", "data-testid"]);
const MARKER = /strings:\s*(\S.*)?$/;

type Hit = { file: string; line: number; rule: string; message: string };

function listFiles(dir: string, out: string[]): void {
    for (const name of readdirSync(dir)) {
        if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) listFiles(path, out);
        else if (/\.tsx?$/.test(name) && !/\.(d|test)\.tsx?$/.test(name)) out.push(path);
    }
}

/** Every key a call can name: each string, and each group of plural forms as one. */
export function keysOf(tree: StringTree, prefix = "", out = new Set<string>()): Set<string> {
    for (const [name, value] of Object.entries(tree)) {
        const key = prefix + name;
        if (typeof value === "string") out.add(key);
        else if (typeof value.other === "string" && Object.keys(value).every((form) => PLURAL_FORMS.has(form))) out.add(key);
        else keysOf(value, `${key}.`, out);
    }
    return out;
}

// calls whose first argument is the locale
const LOCALE_FIRST = new Set(["toLocaleString", "toLocaleDateString", "toLocaleTimeString"]);
const INTL_FORMATS = new Set(["DateTimeFormat", "NumberFormat", "RelativeTimeFormat", "PluralRules", "ListFormat", "DisplayNames"]);

const isPluralGroup = (value: string | StringTree): value is Record<string, string> =>
    typeof value === "object" && typeof value.other === "string" && Object.keys(value).every((form) => PLURAL_FORMS.has(form));
// no locale, `undefined` or `[]` (the system's), or one written in ("en")
const noLocale = (arg: TS.Expression | undefined) =>
    !arg || (ts.isIdentifier(arg) && arg.text === "undefined") || (ts.isArrayLiteralExpression(arg) && arg.elements.length === 0) || ts.isStringLiteral(arg);
const gapsOf = (text: string) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));
const listed = (set: Iterable<string>) => [...set].map((x) => `{${x}}`).join(", ") || "none";

/** Where a translation differs in shape from English: a key, a gap or a plural form. */
export function checkTranslation(en: StringTree, translated: StringTree, language: Language): string[] {
    const forms = new Set<string>(new Intl.PluralRules(language).resolvedOptions().pluralCategories);
    const out: string[] = [];
    const walk = (source: StringTree, target: StringTree, prefix: string) => {
        for (const name of Object.keys(target)) {
            if (!(name in source)) out.push(`"${prefix}${name}" isn't in lang/en.jsonc: remove it`);
        }
        for (const [name, value] of Object.entries(source)) {
            const key = prefix + name;
            const there = target[name];
            if (there === undefined) {
                out.push(`"${key}" isn't translated`);
            } else if (typeof value === "string") {
                if (typeof there !== "string") out.push(`"${key}" is a string in lang/en.jsonc, not a group`);
                else if (!sameSet(gapsOf(value), gapsOf(there))) out.push(`"${key}" has the gaps ${listed(gapsOf(there))}, not ${listed(gapsOf(value))}`);
            } else if (isPluralGroup(value)) {
                if (typeof there !== "object" || !isPluralGroup(there)) {
                    out.push(`"${key}" is a group of plural forms in lang/en.jsonc`);
                    continue;
                }
                const have = new Set(Object.keys(there));
                if (!sameSet(have, forms)) out.push(`"${key}" has the plural forms ${[...have].join(", ")}; ${language} uses ${[...forms].join(", ")}`);
                // every form may drop {count} ("a file"), but keeps the gaps every English
                // form has, and adds none English has nowhere
                const all = new Set(Object.values(value).flatMap((text) => [...gapsOf(text)]));
                const kept = [...gapsOf(value.other)].filter((gap) => gap !== "count" && Object.values(value).every((text) => gapsOf(text).has(gap)));
                for (const [form, text] of Object.entries(there)) {
                    const gaps = gapsOf(text);
                    const extra = [...gaps].filter((gap) => !all.has(gap));
                    const lost = kept.filter((gap) => !gaps.has(gap));
                    if (extra.length || lost.length) out.push(`"${key}.${form}" has the gaps ${listed(gaps)}; lang/en.jsonc's are ${listed(all)}`);
                }
            } else if (typeof there !== "object") {
                out.push(`"${key}" is a group in lang/en.jsonc, not a string`);
            } else {
                walk(value, there, `${key}.`);
            }
        }
    };
    walk(en, translated, "");
    return out;
}

/** A string, or a group of plural forms, by its key. */
export function valueAt(tree: StringTree, key: string): string | StringTree | undefined {
    let at: string | StringTree | undefined = tree;
    for (const name of key.split(".")) at = typeof at === "object" ? at[name] : undefined;
    return at;
}

/** What a string was when it was translated, in eight letters. */
export function fingerprint(value: string | StringTree | undefined): string {
    if (value === undefined) return "-";
    const text = typeof value === "string" ? value : JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
    return createHash("sha256").update(text).digest("hex").slice(0, 8);
}

export const STAMP_LANGUAGES = Object.keys(LANGUAGES) as Language[];
export const STAMPS_HEADER = `// Made by bun run strings:stamp; don't edit by hand.
// What each string was when it was last translated: a fingerprint of it in
// ${STAMP_LANGUAGES.join(", ")}, in that order. A string whose English no
// longer matches is translated again before the gate passes.
`;

/** lang/stamps.jsonc: each key's fingerprints, in STAMP_LANGUAGES order. */
export function readStamps(langDir: string): Map<string, string[]> {
    const file = join(langDir, "stamps.jsonc");
    if (!existsSync(file)) return new Map();
    const stamps = parseJsonc(readFileSync(file, "utf8")) as Record<string, string>;
    return new Map(Object.entries(stamps).map(([key, line]) => [key, line.split(" ")]));
}

export function writeStamps(stamps: Map<string, string[]>): string {
    const lines = [...stamps].map(([key, prints]) => `    ${JSON.stringify(key)}: "${prints.join(" ")}"`);
    return `${STAMPS_HEADER}{\n${lines.join(",\n")}\n}\n`;
}

/** Every language's tree in a lang folder, English first; a missing one is empty.
 * A panel's manifest words are in it too, under "manifest" (manifestTrees). */
export function readLanguages(langDir: string): StringTree[] {
    const manifest = manifestTrees(dirname(langDir));
    return STAMP_LANGUAGES.map((language, i) => {
        const file = join(langDir, `${language}.jsonc`);
        const tree = existsSync(file) ? (parseJsonc(readFileSync(file, "utf8")) as StringTree) : {};
        return manifest ? { ...tree, [MANIFEST_ROOT]: manifest[i]! } : tree;
    });
}

// no lang/en.jsonc has a "manifest" group: the manifest's words can't meet a package's own
const MANIFEST_ROOT = "manifest";

interface ManifestWords {
    name?: string;
    description?: string;
    widgets?: WidgetDeclaration[];
    languages?: unknown;
    store?: Record<string, unknown>;
}

/** A panel's own words in a language: its description, and its name and
 * widgets' words where any language translates them. */
function panelWords(manifest: ManifestWords, languages: PanelLanguages, language: Language): StringTree {
    const translations = Object.values(languages);
    const out: StringTree = {};
    const english = language === "en";
    const words = english ? undefined : languages[language as PanelLanguage];
    const put = (tree: StringTree, key: string, value: string | undefined) => {
        if (value !== undefined) tree[key] = value;
    };
    if (translations.some((t) => t.name)) put(out, "name", english ? manifest.name : words?.name);
    put(out, "description", english ? manifest.description : words?.description);
    const widgets: StringTree = {};
    for (const widget of manifest.widgets ?? []) {
        const said = translations.map((t) => t.widgets?.[widget.id]);
        const mine = words?.widgets?.[widget.id];
        const tree: StringTree = {};
        if (said.some((w) => w?.name)) put(tree, "name", english ? widget.name : mine?.name);
        if (said.some((w) => w?.description)) put(tree, "description", english ? widget.description : mine?.description);
        const options: StringTree = {};
        for (const option of widget.options ?? []) {
            if (said.some((w) => w?.options?.[option.id])) put(options, option.id, english ? option.label : mine?.options?.[option.id]);
        }
        if (Object.keys(options).length) tree.options = options;
        if (Object.keys(tree).length) widgets[widget.id] = tree;
    }
    if (Object.keys(widgets).length) out.widgets = widgets;
    return out;
}

/** A panel's manifest words, in STAMP_LANGUAGES order: its description, name
 * and widgets (panelWords) and its store listing (storeTrees). Null when it
 * isn't translated at all (create-panel's starter, whose words its author
 * writes). */
export function manifestTrees(dir: string): StringTree[] | null {
    const file = join(dir, "manifest.json");
    if (!existsSync(file)) return null;
    const manifest = JSON.parse(readFileSync(file, "utf8")) as ManifestWords;
    if (!manifest.languages && !manifest.store?.languages) return null;
    const languages = validatePanelLanguages(manifest.languages, validateWidgetDeclarations(manifest.widgets));
    const store = storeTrees(dir);
    return STAMP_LANGUAGES.map((language, i) => ({ ...panelWords(manifest, languages, language), ...(store ? { store: store[i]! } : {}) }));
}

/** A panel's store listing, in STAMP_LANGUAGES order: its about page and
 * screenshot descriptions, and the rows of its tables, from manifest.json
 * and store.languages. Null when the package has no translated listing. */
export function storeTrees(dir: string): StringTree[] | null {
    const file = join(dir, "manifest.json");
    if (!existsSync(file)) return null;
    const manifest = JSON.parse(readFileSync(file, "utf8")) as ManifestWords;
    if (!manifest.store?.languages) return null;
    const store = parseStoreManifest(manifest.store)!;
    const about = (path: string) => readFileSync(join(dir, path), "utf8");
    const tree = (words: { about?: string; screenshots?: StoreScreenshot[] } & Partial<Record<StoreTable, StoreRow[]>>): StringTree => {
        const out: StringTree = {};
        if (words.about) out.about = about(words.about);
        const alts = Object.fromEntries((words.screenshots ?? []).flatMap((shot, i) => (shot.alt ? [[String(i + 1), shot.alt]] : [])));
        if (Object.keys(alts).length) out.screenshots = alts;
        for (const table of STORE_TABLES) {
            const rows = words[table] ?? [];
            if (rows.length) out[table] = Object.fromEntries(rows.map((row, i) => [String(i + 1), { name: row.name, detail: row.detail }]));
        }
        return out;
    };
    return STAMP_LANGUAGES.map((language) => (language === "en" ? tree(store) : tree(store.languages[language] ?? {})));
}

/** Store screenshots a manifest names that aren't there. */
function missingScreenshots(dir: string): string[] {
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { store?: unknown };
    const store = parseStoreManifest(manifest.store);
    if (!store) return [];
    const shots = [...store.screenshots, ...Object.values(store.languages).flatMap((words) => words.screenshots ?? [])];
    return shots.flatMap((shot) => [shot.light, shot.dark]).filter((path): path is string => !!path && !existsSync(join(dir, path)));
}

/** Where lang/stamps.jsonc doesn't match the strings as they are now. */
export function checkStamps(langDir: string): string[] {
    const trees = readLanguages(langDir);
    const stamps = readStamps(langDir);
    const keys = keysOf(trees[0]!);
    const out: string[] = [];
    for (const key of keys) {
        const prints = stamps.get(key);
        const now = trees.map((tree) => fingerprint(valueAt(tree, key)));
        if (!prints) out.push(`"${key}" is new since the last translation: translate it, then bun run strings:stamp`);
        else if (prints[0] !== now[0]) out.push(`"${key}" changed in English since it was translated: translate it again, then bun run strings:stamp`);
        else if (prints.join(" ") !== now.join(" ")) out.push(`"${key}" was translated again since the last stamp: bun run strings:stamp`);
    }
    for (const key of stamps.keys()) {
        if (!keys.has(key)) out.push(`"${key}" is stamped but no longer in lang/en.jsonc: bun run strings:stamp`);
    }
    return out;
}

const hasWords = (text: string) => /[A-Za-z]{2,}/.test(text);
// an icon's name, written as the text of its glyph
const isIconName = (text: string) => /^[a-z0-9_]+$/.test(text.trim());

export function checkPackage(dir: string): Hit[] {
    const hits: Hit[] = [];
    const langFile = join(dir, "lang", "en.jsonc");
    if (!existsSync(langFile)) {
        return [{ file: relative(ROOT, dir), line: 0, rule: "missing-string", message: "no lang/en.jsonc: the package's words go there" }];
    }
    const en = parseJsonc(readFileSync(langFile, "utf8")) as StringTree;
    const keys = keysOf(en);
    const langDir = join(dir, "lang");
    for (const name of readdirSync(langDir)) {
        const language = name.replace(/\.jsonc$/, "");
        if (language === "en" || language === "stamps" || language === name) continue;
        const file = relative(ROOT, join(langDir, name));
        if (!Object.hasOwn(LANGUAGES, language)) {
            hits.push({ file, line: 0, rule: "translation", message: `Paperboard isn't written in "${language}" (packages/paperapi/src/strings.ts LANGUAGES)` });
            continue;
        }
        const translated = parseJsonc(readFileSync(join(langDir, name), "utf8")) as StringTree;
        for (const message of checkTranslation(en, translated, language as Language)) hits.push({ file, line: 0, rule: "translation", message });
    }
    for (const language of Object.keys(LANGUAGES)) {
        if (!existsSync(join(langDir, `${language}.jsonc`))) {
            hits.push({ file: relative(ROOT, langDir), line: 0, rule: "translation", message: `no ${language}.jsonc: every language Paperboard has is translated` });
        }
    }
    const ownPanel = relative(ROOT, dir).startsWith("panels/") && existsSync(join(dir, "manifest.json"));
    const manifestJson = ownPanel ? (JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as ManifestWords) : undefined;
    const manifestFile = relative(ROOT, join(dir, "manifest.json"));
    if (manifestJson?.store && !manifestJson.store.languages) {
        hits.push({ file: manifestFile, line: 0, rule: "translation", message: "the store listing has no store.languages: Paperboard's own panels are listed in every language it has" });
    }
    if (manifestJson?.description && !manifestJson.languages) {
        hits.push({ file: manifestFile, line: 0, rule: "translation", message: "the description has no languages: Paperboard's own panels say what they are in every language it has" });
    }
    const manifest = manifestTrees(dir);
    if (manifest) {
        STAMP_LANGUAGES.slice(1).forEach((language, i) => {
            for (const message of checkTranslation(manifest[0]!, manifest[i + 1]!, language)) hits.push({ file: manifestFile, line: 0, rule: "translation", message: `${language}: ${message}` });
        });
        for (const path of missingScreenshots(dir)) hits.push({ file: manifestFile, line: 0, rule: "translation", message: `the store screenshot ${path} isn't there` });
    }
    for (const message of checkStamps(langDir)) hits.push({ file: relative(ROOT, join(langDir, "stamps.jsonc")), line: 0, rule: "stale-translation", message });
    const used = new Set<string>();
    const files: string[] = [];
    listFiles(dir, files);

    for (const file of files) {
        const text = readFileSync(file, "utf8");
        const lines = text.split("\n");
        const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const hit = (node: TS.Node, rule: string, message: string) => {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
            const marked = [lines[line], lines[line - 1] ?? ""].some((l) => MARKER.test(l));
            if (!marked) hits.push({ file: relative(ROOT, file), line: line + 1, rule, message });
        };

        const visit = (node: TS.Node) => {
            if (ts.isCallExpression(node)) {
                const callee = node.expression;
                const isT = (ts.isIdentifier(callee) && callee.text === "t") || (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "t" && callee.name.text === "parts");
                if (isT) {
                    const key = node.arguments[0];
                    if (key && (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key))) {
                        used.add(key.text);
                        if (!keys.has(key.text)) hit(key, "missing-string", `"${key.text}" isn't in lang/en.jsonc`);
                    } else {
                        hit(node, "built-key", "write the key out whole, so the gate can match it to lang/en.jsonc");
                    }
                }
            }
            // a date, number or sort in the system's language, not Paperboard's
            if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
                const method = node.expression.name.text;
                const locale = LOCALE_FIRST.has(method) ? node.arguments[0] : null;
                if (locale !== null && noLocale(locale)) {
                    hit(node, "no-language", `${method} without the language Paperboard shows: pass currentLanguage()`);
                }
            }
            if (ts.isNewExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "Intl" && INTL_FORMATS.has(node.expression.name.text)) {
                if (noLocale(node.arguments?.[0])) {
                    hit(node, "no-language", `Intl.${node.expression.name.text} without the language Paperboard shows: pass currentLanguage()`);
                }
            }
            if (ts.isJsxText(node) && hasWords(node.text) && !isIconName(node.text)) {
                hit(node, "hard-coded-text", `"${node.text.trim().slice(0, 40)}" is written into the JSX: put it in lang/en.jsonc and show t("…")`);
            }
            if (ts.isJsxAttribute(node) && node.initializer) {
                const name = node.name.getText(sf);
                const value = node.initializer;
                const literal = ts.isStringLiteral(value)
                    ? value
                    : ts.isJsxExpression(value) && value.expression && (ts.isStringLiteral(value.expression) || ts.isNoSubstitutionTemplateLiteral(value.expression))
                      ? value.expression
                      : undefined;
                if (literal && !CODE_ATTRIBUTES.has(name) && !name.startsWith("on") && hasWords(literal.text) && /\s|^[A-Z][a-z]/.test(literal.text)) {
                    hit(literal, "hard-coded-text", `${name}="${literal.text.slice(0, 40)}" is written into the JSX: put it in lang/en.jsonc and pass t("…")`);
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }

    for (const key of keys) {
        if (!used.has(key)) hits.push({ file: relative(ROOT, langFile), line: 0, rule: "unused-string", message: `"${key}" is named by no code: remove it` });
    }
    return hits;
}

if (import.meta.main) {
    const dirs = process.argv.slice(2);
    if (!dirs.length) {
        console.error("usage: bun scripts/gate/check-strings.ts <package dir>...");
        process.exit(2);
    }
    const hits = dirs.flatMap((dir) => checkPackage(join(ROOT, dir)));
    for (const h of hits) console.log(`${h.file}:${h.line}: ${h.rule}: ${h.message}`);
    process.exit(hits.length ? 1 : 0);
}
