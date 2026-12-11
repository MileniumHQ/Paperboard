/**
 * The words a package shows people, kept out of its code in lang/en.jsonc
 * and looked up by key, so they can be rewritten and translated in one
 * place. Each package makes its own `t` once:
 *
 *     /// <reference types="@mileniumhq/paperapi/jsonc" />
 *     import en from "../lang/en.jsonc";
 *     export const t = createStrings(en);
 *
 *     t("preview.close")                          // "Close"
 *     t("table.showing", { shown: 3, total: 10 }) // "Showing 3 of 10 rows"
 *     t("drive.files", { count: 1 })              // "1 file", from { "one": …, "other": … }
 *
 * Keys are written out whole at each call, never built, so the gate can
 * match every call to the file (scripts/gate/check-strings.ts).
 */

export type StringTree = { [key: string]: string | StringTree };
export type StringValue = string | number;

const LANGUAGE = "en";
const PLURAL_FORMS = new Set(["zero", "one", "two", "few", "many", "other"]);
const plurals = new Intl.PluralRules(LANGUAGE);
const numbers = new Intl.NumberFormat(LANGUAGE);

export interface Translate {
    /** The string at `key`, its `{name}` gaps filled from `values`; numbers are written the language's way. */
    (key: string, values?: Record<string, StringValue>): string;
    /**
     * The string at `key` cut at its gaps, with each gap's value in its place:
     * for a sentence holding a link or a bold word, rendered as it is in JSX.
     */
    parts<V>(key: string, values: Record<string, V | StringValue>): (string | V)[];
}

export function createStrings(strings: StringTree): Translate {
    function find(key: string, values: Record<string, unknown> | undefined): string {
        let node: string | StringTree | undefined = strings;
        for (const part of key.split(".")) node = typeof node === "object" ? node[part] : undefined;
        if (node === undefined) throw new Error(`No string "${key}" in lang/en.jsonc`);
        if (typeof node === "string") return node;
        const count = values?.count;
        if (typeof count !== "number" || typeof node.other !== "string" || !Object.keys(node).every((form) => PLURAL_FORMS.has(form))) {
            throw new Error(`"${key}" is a group of strings: name one inside it, or give a count for its plural forms`);
        }
        const form = node[plurals.select(count)];
        return typeof form === "string" ? form : node.other;
    }

    function parts<V>(key: string, values: Record<string, V | StringValue>): (string | V)[] {
        const pieces = find(key, values).split(/\{(\w+)\}/);
        return pieces.map((piece, i) => {
            if (i % 2 === 0) return piece;
            if (!(piece in values)) throw new Error(`"${key}" needs a value for {${piece}}`);
            const value = values[piece];
            return typeof value === "number" ? numbers.format(value) : value;
        });
    }

    const t = (key: string, values?: Record<string, StringValue>): string => (values ? parts(key, values).join("") : find(key, undefined));
    t.parts = parts;
    return t;
}
