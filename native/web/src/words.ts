// The words the native app has, so both say the same.
const files = import.meta.glob<string>(["../../app/lang/*.jsonc", "../../paperui/lang/*.jsonc"], { query: "?raw", import: "default", eager: true });

type Tree = { [key: string]: string | Tree };

const base = (tag: string) => tag.split("-")[0].toLowerCase();
const read = (crate: string, tag: string): Tree | undefined => {
    const text = files[`../../${crate}/lang/${tag}.jsonc`];
    return text === undefined ? undefined : JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
};

export const lang = navigator.language || "en";
const tag = ["en", "es-419", "fr-CA"].find((own) => base(own) === base(lang)) ?? "en";
const trees = { app: read("app", tag)!, paperui: read("paperui", tag)! };

/** The string at `key`, with its {gaps} filled. A `count` picks between its plural forms. */
export function say(crate: keyof typeof trees, key: string, values: Record<string, string | number> = {}): string {
    let found: string | Tree | undefined = trees[crate];
    for (const part of key.split(".")) found = typeof found === "object" ? found[part] : undefined;
    if (typeof found === "object") found = found[new Intl.PluralRules(tag).select(Number(values.count))] ?? found.other;
    if (typeof found !== "string") throw new Error(`no string ${key}`);
    return found.replace(/\{(\w+)\}/g, (gap, name) => String(values[name] ?? gap));
}
