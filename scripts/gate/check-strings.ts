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
// A deliberate exception, such as a code sample, carries `strings: <reason>`
// in a comment on its line or the line above.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import type * as TS from "typescript";
import type { StringTree } from "../../packages/paperapi/src/strings";
import { parseJsonc } from "../../packages/paperapi/src/vite";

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
function keysOf(tree: StringTree, prefix = "", out = new Set<string>()): Set<string> {
    for (const [name, value] of Object.entries(tree)) {
        const key = prefix + name;
        if (typeof value === "string") out.add(key);
        else if (typeof value.other === "string" && Object.keys(value).every((form) => PLURAL_FORMS.has(form))) out.add(key);
        else keysOf(value, `${key}.`, out);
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
    const keys = keysOf(parseJsonc(readFileSync(langFile, "utf8")) as StringTree);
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
