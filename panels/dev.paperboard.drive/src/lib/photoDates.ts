// The dates a photo search can say, in English, Spanish and French: which
// words are one, and which moments it takes in. English is understood whatever
// the page's language, whose own words come first. Every time is a wall clock
// kept as if UTC, like a photo's `taken`.

export type Language = "en" | "es" | "fr";

export interface PhotoFacts {
    /** ms: what the clock showed where it was taken */
    taken: number;
    /** below zero, the seasons are the other way around */
    latitude: number | null;
}

export interface Word {
    /** lowercase and without accents */
    word: string;
    /** lowercase, as typed */
    typed: string;
    start: number;
    end: number;
    /** what stands between it and the word before */
    gap: string;
}

const WORD = /\d{4}-\d{1,2}-\d{1,2}|\d{1,4}[/.]\d{1,2}[/.]\d{2,4}|\d{4}-(?:0[1-9]|1[0-2])(?!\d)|(?<!\d)(?:0?[1-9]|1[0-2])\/\d{4}|\d+(?:(?:st|nd|rd|th|er|re|º|ª|['’]?s)(?![\p{L}\p{M}]))?|[\p{L}\p{M}]+/giu;

export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("œ", "oe").replaceAll("æ", "ae").replace(/['’]/g, "");

/** A text's words. Apostrophes and hyphens part them, so "Mia's" is "mia" and "s". */
export function wordsOf(text: string): Word[] {
    let last = 0;
    return [...text.matchAll(WORD)].map((found) => {
        const typed = found[0].toLowerCase();
        const word = { word: fold(typed), typed, start: found.index, end: found.index + typed.length, gap: text.slice(last, found.index) };
        last = word.end;
        return word;
    });
}

// ---------------------------------------------------------------- vocabulary

/**
 * Words that are often something else: a "thing" (summer, Christmas, May) is a
 * date when something says so or nothing is being described; a "short" one
 * (sun, mer) only when it's all that was typed.
 */
export type Weak = "thing" | "short";

type Unit = "day" | "week" | "month" | "year" | "weekend";
type Holiday = "christmas" | "christmasEve" | "christmasDay" | "newYear" | "newYearEve" | "newYearDay" | "halloween" | "valentine" | "easter" | "holyWeek";

type Thing =
    | { is: "month"; month: number; weak?: Weak }
    | { is: "weekday"; day: number; weak?: Weak }
    | { is: "season"; season: number }
    | { is: "holiday"; holiday: Holiday; weak?: Weak }
    | { is: "unit"; unit: Unit }
    /** today, or so many days before it */
    | { is: "day"; back: number };

/** A word's spellings have "|" between them; after ";" come the ones that are often something else. */
interface Vocabulary {
    months: string[];
    /** Sunday first */
    weekdays: string[];
    /** spring, summer, autumn, winter */
    seasons: string[];
    holidays: Partial<Record<Holiday, string>>;
    units: Record<Unit, string>;
    /** today, yesterday, the day before it */
    days: string[];
    /** before and after a date's word, for the one gone by and the current one */
    lastBefore: string;
    lastAfter: string;
    thisBefore: string;
    thisAfter: string;
    numbers: string;
    /** "3 days ago": what comes before the number, and what after the unit */
    ago: [string, string];
    between: string;
    and: string;
    from: string;
    to: string;
    since: string;
    before: string;
    after: string;
    until: string;
    /** between a date's parts: "19th of July" */
    of: string;
    /** before a decade: "les années 90" */
    decade: string;
    /** what says a "thing" is a time: "in May" */
    at: string;
    articles: string;
}

const VOCABULARY: Record<Language, Vocabulary> = {
    en: {
        months: ["january;jan", "february;feb", ";march|mar", "april;apr", ";may", "june;jun", "july;jul", "august;aug", "september;sep|sept", "october;oct", "november;nov", "december;dec"],
        weekdays: ["sunday|sundays;sun", "monday|mondays;mon", "tuesday|tuesdays;tue|tues", "wednesday|wednesdays;wed", "thursday|thursdays;thu|thur|thurs", "friday|fridays;fri", "saturday|saturdays;sat"],
        seasons: ["spring", "summer|summers", "autumn|fall", "winter|winters"],
        holidays: {
            christmas: ";christmas|xmas",
            christmasEve: "christmas eve",
            christmasDay: "christmas day",
            newYear: "new year|new years|new year's",
            newYearEve: "new year's eve|new years eve|new year eve",
            newYearDay: "new year's day|new years day|new year day",
            halloween: ";halloween",
            valentine: "valentine's day|valentines day|valentine's|valentines",
            easter: ";easter",
        },
        units: { day: "day|days", week: "week|weeks", month: "month|months", year: "year|years", weekend: "weekend|weekends" },
        days: ["today", "yesterday", "day before yesterday"],
        lastBefore: "last",
        lastAfter: "",
        thisBefore: "this",
        thisAfter: "",
        numbers: "a|an|one;two;three;four;five;six;seven;eight;nine;ten",
        ago: ["", "ago"],
        between: "between",
        and: "and",
        from: "from",
        to: "to|until|till|through",
        since: "since",
        before: "before",
        after: "after",
        until: "until|till",
        of: "of|the",
        decade: "",
        at: "in|at|during",
        articles: "the",
    },
    es: {
        months: ["enero;ene", "febrero;feb", "marzo;mar", "abril;abr", "mayo;may", "junio;jun", "julio;jul", "agosto;ago", "septiembre|setiembre;sep|sept", "octubre;oct", "noviembre;nov", "diciembre;dic"],
        weekdays: ["domingo|domingos;dom", "lunes;lun", "martes", "miércoles;mié", "jueves;jue", "viernes;vie", "sábado|sábados;sáb"],
        seasons: ["primavera", "verano|veranos", "otoño", "invierno|inviernos"],
        holidays: {
            christmas: ";navidad|navidades",
            christmasEve: "nochebuena",
            christmasDay: "día de navidad",
            newYear: "año nuevo",
            newYearEve: "nochevieja|fin de año",
            newYearDay: "día de año nuevo",
            halloween: ";halloween",
            valentine: "san valentín|día de san valentín",
            easter: ";pascua",
            holyWeek: "semana santa",
        },
        units: { day: "día|días", week: "semana|semanas", month: "mes|meses", year: "año|años", weekend: "fin de semana|fines de semana|finde" },
        days: ["hoy", "ayer", "anteayer|antes de ayer"],
        lastBefore: "pasado|pasada|último|última",
        lastAfter: "pasado|pasada",
        thisBefore: "este|esta",
        thisAfter: "",
        numbers: "un|una|uno;dos;tres;cuatro;cinco;seis;siete;ocho;nueve;diez",
        ago: ["hace", ""],
        between: "entre",
        and: "y",
        from: "de|del|desde",
        to: "a|al|hasta",
        since: "desde",
        before: "antes de|antes del",
        after: "después de|después del",
        until: "hasta",
        of: "de|del|el",
        decade: "años|los años|los",
        at: "en|durante",
        articles: "el|la",
    },
    fr: {
        months: ["janvier;janv", "février;févr|fév", "mars", "avril;avr", "mai", "juin", "juillet;juil", "août", "septembre;sept", "octobre;oct", "novembre;nov", "décembre;déc"],
        weekdays: ["dimanche|dimanches;dim", "lundi|lundis;lun", "mardi|mardis;mar", "mercredi|mercredis;mer", "jeudi|jeudis;jeu", "vendredi|vendredis;ven", "samedi|samedis;sam"],
        seasons: ["printemps", "été|étés", "automne", "hiver|hivers"],
        holidays: {
            christmas: ";noël",
            christmasEve: "réveillon de noël|veille de noël",
            christmasDay: "jour de noël",
            newYear: "nouvel an",
            newYearEve: "saint sylvestre|réveillon du nouvel an",
            newYearDay: "jour de l'an",
            halloween: ";halloween",
            valentine: "saint valentin",
            easter: ";pâques",
        },
        units: { day: "jour|jours", week: "semaine|semaines", month: "mois", year: "an|ans|année|années", weekend: "week-end|week-ends|weekend|weekends" },
        days: ["aujourd'hui", "hier", "avant-hier"],
        lastBefore: "dernier|dernière",
        lastAfter: "dernier|dernière",
        thisBefore: "ce|cet|cette",
        thisAfter: "ci",
        numbers: "un|une;deux;trois;quatre;cinq;six;sept;huit;neuf;dix",
        ago: ["il y a", ""],
        between: "entre",
        and: "et",
        from: "de|du|depuis|d",
        to: "à|au|jusqu'à|jusqu'au|jusqu'en",
        since: "depuis",
        before: "avant",
        after: "après",
        until: "jusqu'à|jusqu'au|jusqu'en",
        of: "de|d",
        decade: "années|les années",
        at: "en|au|à|pendant",
        articles: "le|la|l",
    },
};

type ListName = "lastBefore" | "lastAfter" | "thisBefore" | "thisAfter" | "between" | "and" | "from" | "to" | "since" | "before" | "after" | "until" | "of" | "decade" | "at" | "articles";
const LISTS: ListName[] = ["lastBefore", "lastAfter", "thisBefore", "thisAfter", "between", "and", "from", "to", "since", "before", "after", "until", "of", "decade", "at", "articles"];

interface Lexicon {
    things: Map<string, Thing>;
    numbers: Map<string, number>;
    lists: Record<ListName, string[][]>;
    ago: [string[], string[]][];
}

const split = (list: string) => (list ? list.split("|") : []);
const keyOf = (phrase: string) => wordsOf(phrase).map((w) => w.word);

function lexiconOf(language: Language): Lexicon {
    const things = new Map<string, Thing>();
    const numbers = new Map<string, number>();
    const lists = Object.fromEntries(LISTS.map((name) => [name, [] as string[][]])) as Lexicon["lists"];
    const ago: Lexicon["ago"] = [];
    // the page's language comes last, so its meaning of a word stays
    for (const vocabulary of language === "en" ? [VOCABULARY.en] : [VOCABULARY.en, VOCABULARY[language]]) {
        const add = (names: string, thing: Thing) => split(names).forEach((name) => things.set(keyOf(name).join(" "), thing));
        const both = (entry: string, make: (weak?: Weak) => Thing, weak: (name: string) => Weak) => {
            const [sure = "", other = ""] = entry.split(";");
            add(sure, make());
            split(other).forEach((name) => add(name, make(weak(name))));
        };
        // weekdays first: "mar" is a month where it's both
        vocabulary.weekdays.forEach((entry, day) => both(entry, (weak) => ({ is: "weekday", day, weak }), () => "short"));
        vocabulary.months.forEach((entry, month) => both(entry, (weak) => ({ is: "month", month, weak }), (name) => (name === "mar" ? "short" : "thing")));
        vocabulary.seasons.forEach((names, season) => add(names, { is: "season", season }));
        for (const [holiday, entry] of Object.entries(vocabulary.holidays)) both(entry, (weak) => ({ is: "holiday", holiday: holiday as Holiday, weak }), () => "thing");
        for (const [unit, names] of Object.entries(vocabulary.units)) add(names, { is: "unit", unit: unit as Unit });
        vocabulary.days.forEach((names, back) => add(names, { is: "day", back }));
        vocabulary.numbers.split(";").forEach((names, i) => split(names).forEach((name) => numbers.set(fold(name), i + 1)));
        for (const name of LISTS) lists[name].push(...split(vocabulary[name]).map(keyOf));
        ago.push([keyOf(vocabulary.ago[0]), keyOf(vocabulary.ago[1])]);
    }
    // the longest first
    for (const name of LISTS) lists[name].sort((a, b) => b.length - a.length);
    return { things, numbers, lists, ago };
}

const lexicons = new Map<Language, Lexicon>();

/** What can be suggested: the dates worth typing, as the page's language writes them. */
export function dateNames(language: Language): string[] {
    const v = VOCABULARY[language];
    const first = (entry: string) => entry.split(/[;|]/).find(Boolean)!;
    const extra = {
        en: ["today", "yesterday", "this week", "this weekend", "this month", "this year", "last week", "last weekend", "last month", "last year", "last spring", "last summer", "last autumn", "last winter", "last Christmas"],
        es: ["hoy", "ayer", "esta semana", "este fin de semana", "este mes", "este año", "la semana pasada", "el fin de semana pasado", "el mes pasado", "el año pasado", "la primavera pasada", "el verano pasado", "el otoño pasado", "el invierno pasado", "la Navidad pasada"],
        fr: ["aujourd'hui", "hier", "cette semaine", "ce week-end", "ce mois-ci", "cette année", "la semaine dernière", "le week-end dernier", "le mois dernier", "l'année dernière", "le printemps dernier", "l'été dernier", "l'automne dernier", "l'hiver dernier", "Noël dernier"],
    }[language];
    const capital = (name: string) => (language === "en" ? name.replace(/(^| )\p{L}/gu, (letter) => letter.toUpperCase()) : name);
    return [...extra, ...v.months.map(first).map(capital), ...v.weekdays.map(first).map(capital), ...v.seasons.map(first), ...Object.values(v.holidays).map(first).map(capital)];
}

// ---------------------------------------------------------------- moments

/** From the first moment to the one after the last. */
type Span = readonly [number, number];

/** One stretch of time; `year` when one was typed. `day`: a single day, whose month a bare number can borrow. */
type Stretch = { type: "span"; span: (south: boolean) => Span; year?: number; day?: true };
/** Comes round every year. */
type Yearly = { type: "yearly"; span: (year: number, south: boolean) => Span; day?: true };
type Term = Stretch | Yearly | { type: "weekly"; days: readonly number[] };

const DAY = 86_400_000;
/** Months and days past their ends carry over, as Date's do. */
const at = (year: number, month: number, day = 1) => Date.UTC(year, month, day);
const days = (start: number, count: number): Span => [start, start + count * DAY];

const span = (from: Span): Stretch => ({ type: "span", span: () => from });
const yearly = (of: Yearly["span"]): Yearly => ({ type: "yearly", span: of });
const inYear = (term: Yearly, year: number): Stretch => ({ type: "span", year, day: term.day, span: (south) => term.span(year, south) });

function easterSunday(year: number): number {
    const golden = year % 19;
    const century = Math.floor(year / 100);
    const epact = (19 * golden + century - Math.floor(century / 4) - Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3) + 15) % 30;
    const weekday = (32 + 2 * (century % 4) + 2 * Math.floor((year % 100) / 4) - epact - ((year % 100) % 4)) % 7;
    const late = Math.floor((golden + 11 * epact + 22 * weekday) / 451);
    const monthDay = epact + weekday - 7 * late + 114;
    return at(year, Math.floor(monthDay / 31) - 1, (monthDay % 31) + 1);
}

const HOLIDAYS: Record<Holiday, (year: number) => Span> = {
    // Christmas Eve is where much of it is celebrated
    christmas: (y) => days(at(y, 11, 24), 2),
    christmasEve: (y) => days(at(y, 11, 24), 1),
    christmasDay: (y) => days(at(y, 11, 25), 1),
    // "New Year 2024" is the night that began it
    newYear: (y) => days(at(y - 1, 11, 31), 2),
    newYearEve: (y) => days(at(y, 11, 31), 1),
    newYearDay: (y) => days(at(y, 0, 1), 1),
    halloween: (y) => days(at(y, 9, 31), 1),
    valentine: (y) => days(at(y, 1, 14), 1),
    // Friday to Monday
    easter: (y) => days(easterSunday(y) - 2 * DAY, 4),
    holyWeek: (y) => days(easterSunday(y) - 7 * DAY, 8),
};

/** Spring begins in March, and south of the equator in September; each is named by the year it begins in. */
const season = (index: number) => (year: number, south: boolean): Span => {
    const month = (2 + 3 * index + (south ? 6 : 0)) % 12;
    return [at(year, month), at(year, month + 3)];
};

function termOfThing(thing: Thing): Term | null {
    if (thing.is === "month") return yearly((y) => [at(y, thing.month), at(y, thing.month + 1)]);
    if (thing.is === "season") return yearly(season(thing.season));
    if (thing.is === "holiday") return yearly(HOLIDAYS[thing.holiday]);
    if (thing.is === "weekday") return { type: "weekly", days: [thing.day] };
    if (thing.is === "unit" && thing.unit === "weekend") return { type: "weekly", days: [6, 0] };
    return null;
}

/** The week, month and so on that's `back` before the current one. */
function unitAgo(unit: Unit, back: number, today: number): Term {
    const now = new Date(today);
    const [y, m, d] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
    // weeks begin on Monday
    const monday = at(y, m, d - ((now.getUTCDay() + 6) % 7));
    if (unit === "day") return span(days(at(y, m, d - back), 1));
    if (unit === "week") return span(days(monday - back * 7 * DAY, 7));
    if (unit === "weekend") return span(days(monday + (5 - back * 7) * DAY, 2));
    if (unit === "month") return span([at(y, m - back), at(y, m - back + 1)]);
    return { type: "span", year: y - back, span: () => [at(y - back, 0), at(y - back + 1, 0)] };
}

/** "last June", "this Saturday", "last summer": the one gone by, or the current one. */
function current(thing: Thing, last: boolean, today: number): Term | null {
    if (thing.is === "unit") return thing.unit === "day" ? null : unitAgo(thing.unit, last ? 1 : 0, today);
    const now = new Date(today);
    const year = now.getUTCFullYear();
    const midnight = at(year, now.getUTCMonth(), now.getUTCDate());
    if (thing.is === "weekday") {
        const since = last ? (now.getUTCDay() - thing.day + 7) % 7 || 7 : ((now.getUTCDay() + 6) % 7) - ((thing.day + 6) % 7);
        return span(days(midnight - since * DAY, 1));
    }
    const term = termOfThing(thing);
    if (term?.type !== "yearly") return null;
    return {
        type: "span",
        span: (south) => {
            const found = [year, year - 1, year - 2].map((y) => term.span(y, south));
            // the current one is the one going on, else this year's
            return last ? found.find(([, end]) => end <= midnight)! : (found.find(([start, end]) => start <= midnight && midnight < end) ?? found[0]!);
        },
    };
}

export function dateMatches(term: Term, { taken, latitude }: PhotoFacts): boolean {
    if (term.type === "weekly") return term.days.includes(new Date(taken).getUTCDay());
    const south = latitude !== null && latitude < 0;
    const inside = ([start, end]: Span) => taken >= start && taken < end;
    if (term.type === "span") return inside(term.span(south));
    const year = new Date(taken).getUTCFullYear();
    return [year - 1, year, year + 1].some((y) => inside(term.span(y, south)));
}

// ---------------------------------------------------------------- reading

export interface DateRead {
    /** the word after its last */
    end: number;
    term: Term;
    weak?: Weak;
}

/** Reads the date beginning at a word, if one does. */
export function dateReader(words: readonly Word[], language: Language, today: number): (from: number) => DateRead | null {
    let found = lexicons.get(language);
    if (!found) lexicons.set(language, (found = lexiconOf(language)));
    const { things, numbers, lists, ago } = found;
    const thisYear = new Date(today).getUTCFullYear();

    const word = (i: number) => words[i]?.word ?? "";
    const follows = (i: number, phrase: readonly string[]) => phrase.every((w, k) => word(i + k) === w);
    /** how many words one of a list's phrases takes at `i`; 0 for none */
    const taken = (name: ListName, i: number) => lists[name].find((phrase) => follows(i, phrase))?.length ?? 0;
    const thingAt = (i: number): { thing: Thing; end: number } | null => {
        for (let length = 4; length > 0; length--) {
            if (i + length > words.length) continue;
            const thing = things.get(words.slice(i, i + length).map((w) => w.word).join(" "));
            if (thing) return { thing, end: i + length };
        }
        return null;
    };

    const dayNumber = (i: number): number | null => {
        const found = /^(\d{1,2})(?:st|nd|rd|th|er|re|º|ª)?$/.exec(word(i));
        const day = found ? Number(found[1]) : 0;
        return day >= 1 && day <= 31 ? day : null;
    };
    /** a year at `i`, maybe after "of" or "de" */
    const yearAt = (i: number): { year: number; end: number } | null => {
        for (let j = i; j <= i + 1; j++) {
            if (/^(19|20)\d\d$/.test(word(j))) return { year: Number(word(j)), end: j + 1 };
            if (taken("of", j) !== 1) break;
        }
        return null;
    };

    const dayOfYear = (month: number, day: number, end: number): DateRead | null => {
        // 29 February is a day of some years
        if (new Date(at(2000, month, day)).getUTCMonth() !== month) return null;
        const term: Yearly = { ...yearly((y) => (new Date(at(y, month, day)).getUTCMonth() === month ? days(at(y, month, day), 1) : [0, 0])), day: true };
        const year = yearAt(end);
        if (!year) return { end, term };
        if (new Date(at(year.year, month, day)).getUTCMonth() !== month) return null;
        return { end: year.end, term: inYear(term, year.year) };
    };

    const numeric = (i: number): DateRead | null => {
        const monthly = /^(?:(\d{4})-(\d\d)|(\d{1,2})\/(\d{4}))$/.exec(word(i));
        if (monthly) {
            const [year, month] = [Number(monthly[1] ?? monthly[4]), Number(monthly[2] ?? monthly[3]) - 1];
            return { end: i + 1, term: { type: "span", year, span: () => [at(year, month), at(year, month + 1)] } };
        }
        const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(word(i));
        const local = /^(\d{1,2})[/.](\d{1,2})[/.](\d{2}|\d{4})$/.exec(word(i));
        if (!iso && !local) return null;
        const [year, month, day] = iso
            ? [Number(iso[1]), Number(iso[2]), Number(iso[3])]
            : [Number(local![3]), Number(local![language === "en" ? 1 : 2]), Number(local![language === "en" ? 2 : 1])];
        const full = year >= 100 ? year : year <= thisYear % 100 ? 2000 + year : 1900 + year;
        const start = at(full, month - 1, day);
        const real = new Date(start);
        if (real.getUTCMonth() !== month - 1 || real.getUTCDate() !== day) return null;
        return { end: i + 1, term: { type: "span", year: full, day: true, span: () => days(start, 1) } };
    };

    const decade = (i: number): DateRead | null => {
        const lead = taken("decade", i);
        const found = (lead ? /^(\d\d|\d{4})s?$/ : /^(\d\d|\d{4})s$/).exec(word(i + lead));
        const number = found ? Number(found[1]) : 1;
        if (number % 10 !== 0 || (number > 99 && (number < 1900 || number > 2090))) return null;
        const first = number > 99 ? number : number >= 30 ? 1900 + number : 2000 + number;
        return { end: i + lead + 1, term: span([at(first, 0), at(first + 10, 0)]) };
    };

    const agoAt = (i: number): DateRead | null => {
        for (const [before, after] of ago) {
            if (!follows(i, before)) continue;
            const count = i + before.length;
            const number = /^\d{1,3}$/.test(word(count)) ? Number(word(count)) : numbers.get(word(count));
            const unit = thingAt(count + 1);
            if (number === undefined || unit?.thing.is !== "unit" || !follows(unit.end, after)) continue;
            return { end: unit.end + after.length, term: unitAgo(unit.thing.unit, number, today) };
        }
        return null;
    };

    /** A day, month, year or the like: not a range. */
    const single = (i: number): DateRead | null => {
        const read = numeric(i) ?? agoAt(i) ?? decade(i);
        if (read) return read;

        for (const [list, last] of [["lastBefore", true], ["thisBefore", false]] as const) {
            const length = taken(list, i);
            const named = length ? thingAt(i + length) : null;
            const term = named && current(named.thing, last, today);
            // "ce mois-ci" says it twice
            if (term) return { end: named.end + taken("thisAfter", named.end), term };
        }

        const named = thingAt(i);
        if (named) {
            const { thing, end } = named;
            if (thing.is === "day") return { end, term: unitAgo("day", thing.back, today) };
            for (const [list, last] of [["lastAfter", true], ["thisAfter", false]] as const) {
                const length = taken(list, end);
                const term = length ? current(thing, last, today) : null;
                if (term) return { end: end + length, term };
            }
            if (thing.is === "month") {
                const day = dayNumber(end);
                const dated = day === null ? null : dayOfYear(thing.month, day, end + 1);
                if (dated) return dated;
            }
            const term = termOfThing(thing);
            if (!term) return null;
            if (term.type === "yearly") {
                const year = yearAt(end);
                if (year) return { end: year.end, term: inYear(term, year.year) };
            }
            return { end, term, weak: thing.is === "season" || thing.is === "unit" ? "thing" : thing.weak };
        }

        const day = dayNumber(i);
        if (day !== null) {
            let j = i + 1;
            while (j < i + 3 && taken("of", j) === 1) j++;
            const month = thingAt(j);
            if (month?.thing.is === "month") return dayOfYear(month.thing.month, day, month.end);
        }

        if (/^(19|20)\d\d$/.test(word(i))) {
            const year = Number(word(i));
            return { end: i + 1, term: { type: "span", year, span: () => [at(year, 0), at(year + 1, 0)] } };
        }
        return null;
    };

    const dash = (i: number) => /^\s*[-–—]\s*$/.test(words[i]?.gap ?? "");

    /** A bare day number borrows the other end's month: "du 3 au 5 juillet", "July 19-21". */
    const sameMonth = (number: number, other: Term): Term | null => {
        if (other.type === "weekly" || !other.day) return null;
        const of = ([start]: Span) => {
            const date = new Date(start);
            return days(at(date.getUTCFullYear(), date.getUTCMonth(), number), 1);
        };
        if (other.type === "yearly") return yearly((y, south) => of(other.span(y, south)));
        return { ...other, span: (south: boolean) => of(other.span(south)) };
    };

    /** From one date to another. An end without a year takes the other's. */
    const between = (a: Term, b: Term): Term | null => {
        if (a.type === "weekly" || b.type === "weekly") return null;
        if (a.type === "yearly" && b.type === "yearly") {
            return yearly((y, south) => {
                const [start] = a.span(y, south);
                const [, end] = b.span(y, south);
                return [start, end > start ? end : b.span(y + 1, south)[1]];
            });
        }
        const yearOf = (term: Stretch, [start]: Span) => term.year ?? new Date(start).getUTCFullYear();
        const ends = (south: boolean): [Span, Span] => {
            if (a.type === "span") {
                const first = a.span(south);
                if (b.type === "span") return [first, b.span(south)];
                const year = yearOf(a, first);
                const second = b.span(year, south);
                return [first, second[1] > first[0] ? second : b.span(year + 1, south)];
            }
            const second = (b as Stretch).span(south);
            const year = yearOf(b as Stretch, second);
            const first = a.span(year, south);
            return [first[0] < second[1] ? first : a.span(year - 1, south), second];
        };
        return {
            type: "span",
            span: (south) => {
                const [[start], [, end]] = ends(south);
                return [start, end];
            },
        };
    };

    const range = (i: number): DateRead | null => {
        for (const [opening, middle] of [["between", "and"], ["from", "to"], [null, "to"]] as const) {
            const lead = opening ? taken(opening, i) : 0;
            if (opening && !lead) continue;
            const start = i + lead;
            const first = single(start);
            const after = first ? first.end : start + 1;
            if (!first && dayNumber(start) === null) continue;
            const joined = taken(middle, after);
            if (!joined && !dash(after)) continue;
            const next = after + joined;
            const second = single(next);
            const a = first?.term ?? (second && sameMonth(dayNumber(start)!, second.term));
            const number = second ? null : dayNumber(next);
            const b = second?.term ?? (first && number !== null ? sameMonth(number, first.term) : null);
            const term = a && b && between(a, b);
            if (!term) continue;
            const year = second ? null : yearAt(next + 1);
            const dated = year && term.type === "yearly" ? { end: year.end, term: inYear(term, year.year) } : null;
            return dated ?? { end: second ? second.end : next + 1, term };
        }
        return null;
    };

    /** "since 2022", "before June", "after Christmas 2023". */
    const open = (i: number): DateRead | null => {
        for (const list of ["since", "before", "after", "until"] as const) {
            const length = taken(list, i);
            const read = length ? single(i + length) : null;
            if (!read || read.term.type === "weekly") continue;
            const { term } = read;
            const from = (south: boolean): Span => {
                if (term.type === "span") return term.span(south);
                // without a year, the latest one that has begun
                const found = term.span(thisYear, south);
                return found[0] <= today ? found : term.span(thisYear - 1, south);
            };
            const bounds: Record<typeof list, (s: Span) => Span> = {
                since: ([start]) => [start, Infinity],
                before: ([start]) => [-Infinity, start],
                after: ([, end]) => [end, Infinity],
                until: ([, end]) => [-Infinity, end],
            };
            return { end: read.end, term: { type: "span", span: (south) => bounds[list](from(south)) } };
        }
        return null;
    };

    return (from) => range(from) ?? open(from) ?? single(from);
}

/** Whether what comes before a word says it's a time: "in May", "en el verano". */
export function saidAsTime(words: readonly Word[], from: number, language: Language): boolean {
    const lists = [VOCABULARY.en, VOCABULARY[language]];
    let i = from - 1;
    if (lists.some((v) => split(v.articles).includes(words[i]?.word ?? ""))) i--;
    // as typed: "à" says a time, "a" is a word of English
    return lists.some((v) => split(v.at).includes(words[i]?.typed ?? ""));
}
