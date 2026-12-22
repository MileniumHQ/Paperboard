// What someone typed in the photo search: "mia beach last summer" is the
// person Mia, last summer, and a description of a beach. Names and dates are
// picked out, each a part a photo has to match, and the words left over are
// for the description search. It runs on every key press, in the page.
import { dateMatches, dateNames, dateReader, fold, saidAsTime, wordsOf, type DateRead, type Language, type PhotoFacts, type Word } from "./photoDates";

export type { Language, PhotoFacts };

export type Part =
    | { kind: "dates"; text: string; matches(photo: PhotoFacts): boolean }
    /** every id whose name this text is: a photo with any of them matches */
    | { kind: "named"; text: string; ids: readonly string[] };

/** A person, pet, album, place, camera or media type, and what it's called. */
export interface Named {
    id: string;
    names: readonly string[];
}

export interface PhotoQuery {
    parts: readonly Part[];
    /** what's left, for the description search */
    words: string;
}

export interface QueryOptions {
    language: Language;
    today: number;
    named: readonly Named[];
}

/** Words that only join a part to the rest, and go with it. */
const JOINING: Record<Language, string> = {
    en: "photo photos picture pictures pic pics image images of in from at on with and taken the a an during",
    es: "foto fotos imagen imagenes de del en con y tomada tomadas sacada sacadas hecha hechas durante el la los las a al",
    fr: "photo photos image images de des du d en a au aux avec et prise prises pendant dans chez le la les l",
};

/** A name's words, kept: the same thousands are asked for on every key press. */
const spelled = new Map<string, string>();
function keyOf(name: string): string {
    let key = spelled.get(name);
    if (key === undefined) spelled.set(name, (key = wordsOf(name).map((w) => w.word).join(" ")));
    return key;
}

interface Names {
    ids: Map<string, Set<string>>;
    /** the most words a name has */
    longest: number;
}

function namesOf(named: readonly Named[]): Names {
    const ids = new Map<string, Set<string>>();
    let longest = 0;
    for (const { id, names } of named) {
        for (const name of names) {
            const key = keyOf(name);
            if (!key) continue;
            let found = ids.get(key);
            if (!found) {
                ids.set(key, (found = new Set()));
                longest = Math.max(longest, key.split(" ").length);
            }
            found.add(id);
        }
    }
    return { ids, longest };
}

/** The longest name beginning at a word, in the singular or plural. */
function nameAt(words: readonly Word[], from: number, { ids, longest }: Names): { end: number; ids: Set<string> } | null {
    for (let end = Math.min(words.length, from + longest); end > from; end--) {
        const key = words.slice(from, end).map((w) => w.word).join(" ");
        const last = words[end - 1]!.word;
        const found = ids.get(key) ?? (last.length > 3 && last.endsWith("s") ? ids.get(key.slice(0, -1)) : undefined) ?? (last.length > 2 ? ids.get(`${key}s`) : undefined);
        if (found) return { end, ids: found };
    }
    return null;
}

type Found = { from: number; end: number } & ({ date: DateRead } | { ids: Set<string> });

const possessive = (word: Word | undefined) => word?.word === "s" && /^['’]$/.test(word.gap);

export function readPhotoQuery(text: string, { language, today, named }: QueryOptions): PhotoQuery {
    const words = wordsOf(text);
    const names = namesOf(named);
    const readDate = dateReader(words, language, today);
    const joining = new Set([...JOINING.en.split(" "), ...JOINING[language].split(" ")]);

    const found: Found[] = [];
    for (let from = 0; from < words.length; ) {
        const name = nameAt(words, from, names);
        const date = readDate(from);
        // the longer of the two; a name, when they're the same words
        if (date && (!name || date.end > name.end)) found.push({ from, end: date.end, date });
        else if (name) found.push({ from, end: name.end + (possessive(words[name.end]) ? 1 : 0), ids: name.ids });
        else {
            from++;
            continue;
        }
        from = found.at(-1)!.end;
    }

    const covered = new Set(found.flatMap(({ from, end }) => Array.from({ length: end - from }, (_, i) => from + i)));
    const describes = words.some((w, i) => !covered.has(i) && !joining.has(w.word));
    const meant = found.filter((one) => {
        if (!("date" in one) || !one.date.weak) return true;
        if (one.date.weak === "short") return words.length === 1;
        return !describes || saidAsTime(words, one.from, language);
    });
    if (meant.length === 0) return { parts: [], words: text.trim() };

    const used = new Set<number>();
    for (const { from, end } of meant) for (let i = from; i < end; i++) used.add(i);
    const isJoining = (i: number) => words[i] !== undefined && !used.has(i) && (joining.has(words[i]!.word) || possessive(words[i]));
    for (const { from, end } of meant) {
        for (let i = from - 1; isJoining(i); i--) used.add(i);
        for (let i = end; isJoining(i); i++) used.add(i);
    }

    const textOf = (from: number, end: number) => text.slice(words[from]!.start, words[end - 1]!.end);
    const left: string[] = [];
    for (let i = 0; i < words.length; i++) {
        if (used.has(i)) continue;
        const from = i;
        while (i + 1 < words.length && !used.has(i + 1)) i++;
        left.push(textOf(from, i + 1));
    }
    return {
        parts: meant.map((one): Part => {
            if ("ids" in one) return { kind: "named", text: textOf(one.from, one.end), ids: [...one.ids] };
            const { term } = one.date;
            return { kind: "dates", text: textOf(one.from, one.end), matches: (photo) => dateMatches(term, photo) };
        }),
        words: left.join(" "),
    };
}

export interface Suggestion {
    /** the whole search, completed */
    text: string;
    /** of the name it ends in; none for a date */
    ids: readonly string[];
}

/** How the last words typed could end, among the names and dates, going by as many of them as any begins with. */
export function suggestions(text: string, { language, named }: QueryOptions, most: number): Suggestion[] {
    const words = wordsOf(text);
    if (words.length === 0) return [];
    const joining = new Set([...JOINING.en.split(" "), ...JOINING[language].split(" ")]);
    // after a space or the like, the last word is finished
    const finished = text.length > words.at(-1)!.end;

    const candidates = new Map<string, { name: string; ids: Set<string> }>();
    const add = (name: string, id?: string) => {
        const key = keyOf(name);
        let one = candidates.get(key);
        if (!one) candidates.set(key, (one = { name, ids: new Set() }));
        if (id !== undefined) one.ids.add(id);
    };
    for (const { id, names } of named) for (const name of names) add(name, id);
    for (const name of dateNames(language)) add(name);
    const sorted = [...candidates].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    const found = new Map<string, Suggestion>();
    for (let from = 0; from < words.length && found.size === 0; from++) {
        const typed = words.slice(from).map((w) => w.word).join(" ");
        // "a" and "in" begin half the names there are
        if (typed.length <= 2 && joining.has(typed)) continue;
        const start = finished ? `${typed} ` : typed;
        // names before dates
        for (const dates of [false, true]) {
            for (const [key, { name, ids }] of sorted) {
                if (found.size >= most) break;
                if ((ids.size === 0) !== dates || key === typed || !key.startsWith(start)) continue;
                const completed = text.slice(0, words[from]!.start) + name;
                if (!found.has(fold(completed))) found.set(fold(completed), { text: completed, ids: [...ids] });
            }
        }
    }
    return [...found.values()];
}
