// The words the native app has, so both say the same.
import { languageFor, setLanguage } from "@mileniumhq/paperapi/strings";

const files = import.meta.glob<string>(["../../paperboard/lang/*.jsonc", "../../../packages/paperui-native/lang/*.jsonc"], { query: "?raw", import: "default", eager: true });

type Tree = { [key: string]: string | Tree };

const read = (folder: string, tag: string): Tree | undefined => {
    const text = files[`${folder}/lang/${tag}.jsonc`];
    return text === undefined ? undefined : JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
};

// The daemon writes the one that was chosen in the page
export const lang = document.documentElement.lang || navigator.language || "en";
const tag = languageFor([lang]);
// PaperUI has words of its own
setLanguage(tag);
const trees = { app: read("../../paperboard", tag)!, paperui: read("../../../packages/paperui-native", tag)! };

/** The text in the language closest to the page's, as `paper::lang::in_words` finds it. */
export function inWords(words: Record<string, string>): string {
    const base = (tag: string) => tag.split("-")[0]!.toLowerCase();
    const own = Object.keys(words).find((tag) => base(tag) === base(lang));
    return words[own ?? "en"] ?? "";
}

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

/** "4:52 PM" */
export function clockTime(time: number): string {
    const at = new Date(time);
    return timeOf(at.getHours(), at.getMinutes());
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

/** Its whole date: "Dec 11, 2026, 4:05 PM", the way logs have it: "Dec 11, 2026 · 16:05", or only the day: "Dec 11, 2026" or "12/11/2026". */
function wholeOf(time: number, how: string): string {
    const at = new Date(time);
    const month = say("paperui", `files.months.${at.getMonth() + 1}`);
    const date = say("paperui", "files.dateOfYear", { month, day: at.getDate(), year: at.getFullYear() });
    if (how === "*") return date;
    const two = (part: number) => String(part).padStart(2, "0");
    if (how === "%") return say("paperui", "files.plainDate", { month: at.getMonth() + 1, day: at.getDate(), year: at.getFullYear(), month2: two(at.getMonth() + 1), day2: two(at.getDate()) });
    if (how === "#") return say("paperui", "files.dateAndClock", { date, time: `${two(at.getHours())}:${two(at.getMinutes())}` });
    return say("paperui", "files.dateAndTime", { date, time: timeOf(at.getHours(), at.getMinutes()) });
}

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** What's said of a time that a clock showed somewhere, which is kept as if it were UTC. */
export function clockOf(time: number, of: "month" | "moment"): string {
    const at = new Date(time);
    const month = () => say("paperui", `files.wholeMonths.${at.getUTCMonth() + 1}`);
    if (of === "month") return capital(say("paperui", "files.monthOfYear", { month: month(), year: at.getUTCFullYear() }));
    return say("paperui", "files.dateAt", { date: dateOnly(at, true), time: timeOf(at.getUTCHours(), at.getUTCMinutes()) });
}

/** "December 11, 2026", of such a time. */
export function longDate(time: number): string {
    const at = new Date(time);
    return say("paperui", "files.longDate", { month: say("paperui", `files.wholeMonths.${at.getUTCMonth() + 1}`), day: at.getUTCDate(), year: at.getUTCFullYear() });
}

const DAY = 24 * 60 * 60 * 1000;

function dateOnly(at: Date, withYear: boolean): string {
    const month = say("paperui", `files.months.${at.getUTCMonth() + 1}`);
    return say("paperui", withYear ? "files.dateOfYear" : "files.date", { month, day: at.getUTCDate(), year: at.getUTCFullYear() });
}

/** The day of such a time: "today", "Saturday" or "Sat, Jul 19". */
function dayOf(time: number): string {
    const [at, now] = [new Date(time), new Date()];
    const ago = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY) - Math.floor(time / DAY);
    const weekday = (of: string) => say("paperui", `files.${of}.${at.getUTCDay() || 7}`);
    if (ago === 0 || ago === 1) return say("paperui", ago ? "files.lastDay" : "files.thisDay");
    if (ago > 1 && ago < 7) return weekday("wholeDays");
    return say("paperui", "files.dayOf", { weekday: weekday("days"), date: dateOnly(at, at.getUTCFullYear() !== now.getFullYear()) });
}

/** "Jul 3 – 10, 2024". */
function daysOf(first: number, last: number): string {
    const [from, to] = [new Date(first), new Date(last)];
    const year = to.getUTCFullYear();
    if (Math.floor(first / DAY) === Math.floor(last / DAY)) return dateOnly(to, true);
    if (from.getUTCFullYear() === year && from.getUTCMonth() === to.getUTCMonth()) {
        return say("paperui", "files.daysOf", { month: say("paperui", `files.months.${to.getUTCMonth() + 1}`), day: from.getUTCDate(), last: to.getUTCDate(), year });
    }
    return say("paperui", "files.fromTo", { from: dateOnly(from, from.getUTCFullYear() !== year), to: dateOnly(to, true) });
}

/** As short as a list has it: "4:05 PM" when it's today, "yesterday", "Nov 3" or "Mar 2, 2024". */
function lately(time: number): string {
    const at = new Date(time);
    const shown = Date.UTC(at.getFullYear(), at.getMonth(), at.getDate());
    const now = new Date();
    const ago = (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - shown) / DAY;
    if (ago === 0) return timeOf(at.getHours(), at.getMinutes());
    return ago === 1 ? say("paperui", "files.lastDay") : dateOnly(new Date(shown), at.getFullYear() !== now.getFullYear());
}

/** Reads what a panel says, with each time in it the way it's said here. A panel puts them between two marks. */
export function readPanel(text: string): any {
    if (!/\uE000|\\ue000/i.test(text)) return JSON.parse(text);
    const said = (_: string, clock: string, from: string | undefined, time: string, place: number) => {
        const day = () => (from === "~" ? dayOf(Number(time)) : daysOf(Number(from!.slice(0, -1)), Number(time)));
        const at = new Date(Number(time));
        const date = clock === "@" ? timeOf(Number(time), 0) : clock === "^" ? timeOf(at.getHours(), at.getMinutes()) : clock === "&" ? lately(Number(time)) : "!#*%".includes(clock || " ") ? wholeOf(Number(time), clock) : clock ? clockOf(Number(time), "moment") : from ? day() : dateOf(Number(time));
        return place === 0 ? capital(date) : date;
    };
    return JSON.parse(text, (_, value) => (typeof value === "string" ? value.replace(/\uE000([=@!#*%^&]?)((?:-?\d+)?~)?(-?\d+)\uE001/g, said) : value));
}
