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

function timeOf(hour: number, minute: number): string {
    return say("paperui", `files.${hour < 12 ? "morning" : "afternoon"}`, { hour: ((hour + 11) % 12) + 1, hour24: hour, minute: String(minute).padStart(2, "0") });
}

/** A time inside a sentence: "today at 4:52 PM". */
function dateOf(time: number): string {
    const [at, now] = [new Date(time), new Date()];
    const words = (key: string, values: Record<string, string | number>) => say("paperui", `files.${key}`, values);
    const clock = timeOf(at.getHours(), at.getMinutes());
    for (const [key, days] of [["today", 0], ["yesterday", -1], ["tomorrow", 1]] as const) {
        if (new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).toDateString() === at.toDateString()) return words(key, { time: clock });
    }
    const values = { month: words(`months.${at.getMonth() + 1}`, {}), day: at.getDate(), year: at.getFullYear() };
    return words("dateAt", { date: words(at.getFullYear() === now.getFullYear() ? "date" : "dateOfYear", values), time: clock });
}

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** What's said of a time that a clock showed somewhere, which is kept as if it were UTC. */
export function clockOf(time: number, of: "month" | "moment"): string {
    const at = new Date(time);
    const year = at.getUTCFullYear();
    const month = (of: string) => say("paperui", `files.${of}.${at.getUTCMonth() + 1}`);
    if (of === "month") return capital(say("paperui", "files.monthOfYear", { month: month("wholeMonths"), year }));
    const date = say("paperui", "files.dateOfYear", { month: month("months"), day: at.getUTCDate(), year });
    return say("paperui", "files.dateAt", { date, time: timeOf(at.getUTCHours(), at.getUTCMinutes()) });
}

/** Reads what a panel says, with each time in it the way it's said here. A panel puts them between two marks. */
export function readPanel(text: string): any {
    if (!/\uE000|\\ue000/i.test(text)) return JSON.parse(text);
    const said = (_: string, clock: string, time: string, place: number) => {
        const date = clock ? clockOf(Number(time), "moment") : dateOf(Number(time));
        return place === 0 ? capital(date) : date;
    };
    return JSON.parse(text, (_, value) => (typeof value === "string" ? value.replace(/\uE000(=?)(-?\d+)\uE001/g, said) : value));
}
