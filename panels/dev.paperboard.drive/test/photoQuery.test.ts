// What a photo search understands, as a table: each search, the parts it's
// read as with a photo taken that it takes and one it doesn't, and the words
// left for the description search.
import { describe, expect, test } from "bun:test";
import { readPhotoQuery, suggestions, type Language, type Named } from "../src/lib/photoQuery";

/** A Monday. */
const TODAY = Date.UTC(2026, 11, 21, 15, 30);

const NAMED: Named[] = [
    { id: "mia", names: ["Mia"] },
    { id: "mia-chen", names: ["Mia Chen"] },
    { id: "other-mia", names: ["mia"] },
    { id: "june", names: ["June"] },
    { id: "zoe", names: ["Zoé"] },
    { id: "paris", names: ["Paris"] },
    { id: "ny", names: ["New York"] },
    { id: "videos", names: ["Videos", "Vidéos"] },
    { id: "trip", names: ["Summer 2023"] },
    { id: "dog", names: ["Dog"] },
];

const read = (text: string, language: Language) => readPhotoQuery(text, { language, today: TODAY, named: NAMED });

/** A date, "-" before it for south of the equator. */
const photo = (date: string) => ({ taken: Date.parse(`${date.replace(/^-/, "")}T12:00:00Z`), latitude: date.startsWith("-") ? -33 : 45 });

/** A named part as its ids; a date as a day it takes in and one it doesn't. */
type Expected = string | [string, string];
type Row = [Language, string, Expected[], string?];

const TABLE: Row[] = [
    ["en", "2024", [["2024-03-01", "2023-12-31"]]],
    ["en", "June 2024", [["2024-06-30", "2024-07-01"]]],
    ["en", "sep 2024", [["2024-09-02", "2024-10-02"]]],
    ["en", "19 July 2024", [["2024-07-19", "2024-07-18"]]],
    ["en", "July 19, 2024", [["2024-07-19", "2023-07-19"]]],
    ["en", "2024-07-19", [["2024-07-19", "2024-07-20"]]],
    ["en", "7/19/2024", [["2024-07-19", "2024-07-20"]]],
    ["es", "19/7/2024", [["2024-07-19", "2024-07-20"]]],
    ["fr", "1/7/2024", [["2024-07-01", "2024-01-07"]]],
    ["en", "2024-07", [["2024-07-31", "2024-08-01"]]],
    ["en", "07/2024", [["2024-07-01", "2024-06-30"]]],
    ["en", "4th of July", [["2019-07-04", "2019-07-05"]]],
    ["en", "today", [["2026-12-21", "2026-12-20"]]],
    ["en", "yesterday morning", [["2026-12-20", "2026-12-21"]], "morning"],
    ["en", "last week", [["2026-12-14", "2026-12-21"]]],
    ["en", "this month", [["2026-12-01", "2026-11-30"]]],
    ["en", "last weekend", [["2026-12-19", "2026-12-12"]]],
    ["en", "3 years ago", [["2023-05-05", "2024-01-01"]]],
    ["en", "two weeks ago", [["2026-12-07", "2026-12-14"]]],
    ["en", "last June", [["2026-06-15", "2025-06-15"]]],
    ["en", "last Saturday", [["2026-12-19", "2026-12-12"]]],
    ["en", "saturday", [["2020-01-04", "2020-01-05"]]],
    ["en", "summer 2022", [["2022-08-31", "2022-09-01"]]],
    ["en", "dog last summer", ["dog", ["2026-07-01", "2025-07-01"]]],
    // south of the equator, the summer going on now isn't the last one
    ["en", "last summer", [["-2026-01-15", "-2026-07-15"]]],
    ["en", "winter 2023", [["2024-02-01", "2023-02-01"]]],
    ["en", "2019-2021", [["2021-12-31", "2022-01-01"]]],
    ["en", "from June to August 2023", [["2023-07-01", "2022-07-01"]]],
    ["en", "between 2019 and 2021", [["2020-01-01", "2018-12-31"]]],
    ["en", "from December to February", [["2020-01-10", "2020-03-10"]]],
    ["en", "July 19-21 2024", [["2024-07-20", "2024-07-22"]]],
    ["en", "since 2022", [["2025-01-01", "2021-12-31"]]],
    ["en", "before 2020", [["2019-12-31", "2020-01-01"]]],
    ["en", "after June 2021", [["2021-07-01", "2021-06-30"]]],
    ["en", "the 90s", [["1995-01-01", "2000-01-01"]]],
    ["en", "2010s", [["2019-12-31", "2020-01-01"]]],
    ["en", "Christmas", [["2020-12-25", "2020-12-23"]]],
    ["en", "last Christmas", [["2025-12-25", "2026-12-25"]]],
    ["en", "new year's eve 2023", [["2023-12-31", "2024-01-01"]]],
    ["en", "easter 2024", [["2024-03-31", "2024-04-02"]]],
    ["en", "halloween", [["2021-10-31", "2021-10-30"]]],
    ["en", "Valentine's Day 2025", [["2025-02-14", "2025-02-13"]]],
    ["en", "christmas tree", [], "christmas tree"],
    ["en", "summer dress", [], "summer dress"],
    ["en", "sunset", [], "sunset"],
    ["en", "cat in the sun", [], "cat in the sun"],
    ["en", "march", [["2020-03-01", "2020-04-01"]]],
    ["en", "protest march", [], "protest march"],
    ["en", "mia in may", ["mia,other-mia", ["2020-05-01", "2020-04-01"]]],
    ["en", "sat", [["2020-01-04", "2020-01-05"]]],
    ["en", "woman sat down", [], "woman sat down"],
    ["en", "dog on a beach", ["dog"], "beach"],
    ["en", "kid on a beach", [], "kid on a beach"],
    ["en", "photos of Mia in Paris in June 2024", ["mia,other-mia", "paris", ["2024-06-01", "2024-05-01"]]],
    ["en", "Mia's birthday cake", ["mia,other-mia"], "birthday cake"],
    ["en", "mia chen with dogs", ["mia-chen", "dog"]],
    ["en", "zoe in new york", ["zoe", "ny"]],
    ["en", "June", ["june"]],
    ["en", "June 2025", [["2025-06-01", "2025-07-01"]]],
    ["en", "Summer 2023", ["trip"]],
    ["en", "video", ["videos"]],
    ["en", "mia beach last summer", ["mia,other-mia", ["2026-08-01", "2025-08-01"]], "beach"],
    ["es", "fotos de Mia en París el verano pasado", ["mia,other-mia", "paris", ["2026-08-01", "2025-08-01"]]],
    ["es", "perro en la playa en Navidad", [["2020-12-24", "2020-12-26"]], "perro en la playa"],
    ["es", "19 de julio de 2024", [["2024-07-19", "2024-07-18"]]],
    ["es", "hace 3 días", [["2026-12-18", "2026-12-19"]]],
    ["es", "la semana pasada", [["2026-12-14", "2026-12-21"]]],
    ["es", "entre 2019 y 2021", [["2019-01-01", "2022-01-01"]]],
    ["es", "de junio a agosto de 2023", [["2023-08-31", "2023-09-01"]]],
    ["es", "antes de 2020", [["2019-01-01", "2020-01-01"]]],
    ["es", "los años 90", [["1999-12-31", "2000-01-01"]]],
    ["es", "barco en el mar", [], "barco en el mar"],
    ["es", "last Saturday", [["2026-12-19", "2026-12-12"]]],
    ["fr", "photos de Zoé à Paris l'été dernier", ["zoe", "paris", ["2026-07-01", "2025-07-01"]]],
    ["fr", "l'année dernière", [["2025-06-01", "2026-06-01"]]],
    ["fr", "ce mois-ci", [["2026-12-01", "2026-11-30"]]],
    ["fr", "avant-hier", [["2026-12-19", "2026-12-20"]]],
    ["fr", "il y a un an", [["2025-02-01", "2026-02-01"]]],
    ["fr", "1er juillet", [["2018-07-01", "2018-07-02"]]],
    ["fr", "du 3 au 5 juillet 2024", [["2024-07-05", "2024-07-06"]]],
    ["fr", "depuis 2022", [["2022-01-01", "2021-12-31"]]],
    ["fr", "jour de l'an 2024", [["2024-01-01", "2024-01-02"]]],
    ["fr", "chien au bord de la mer", [], "chien au bord de la mer"],
    ["fr", "vidéos au printemps", ["videos", ["2020-04-01", "2020-06-01"]]],
];

describe("a photo search", () => {
    test.each(TABLE)("%s: %s", (language, text, expected, words = "") => {
        const query = read(text, language);
        expect(query.words).toBe(words);
        expect(query.parts).toHaveLength(expected.length);
        query.parts.forEach((part, i) => {
            const one = expected[i]!;
            if (part.kind === "named") expect([...part.ids].sort().join()).toBe(one as string);
            else expect([part.matches(photo(one[0]!)), part.matches(photo(one[1]!))]).toEqual([true, false]);
        });
    });

    test("is offered ways to end the words being typed", () => {
        const offer = (text: string, language: Language = "en") => suggestions(text, { language, today: TODAY, named: NAMED }, 3).map((s) => s.text);
        expect(offer("beach mi")).toEqual(["beach Mia", "beach Mia Chen"]);
        expect(offer("mia ")).toEqual(["Mia Chen"]);
        expect(offer("last sum")).toEqual(["last summer"]);
        expect(offer("dog in")).toEqual([]);
        expect(offer("chien l'été d", "fr")).toEqual(["chien l'été dernier"]);
    });

    test("is read quickly among 5,000 names", () => {
        const named = Array.from({ length: 5000 }, (_, i) => ({ id: String(i), names: [`Person Number ${i}`] }));
        const options = { language: "en" as const, today: TODAY, named };
        expect(readPhotoQuery("person number 4321 last summer", options).parts).toHaveLength(2);
        expect(suggestions("person number 432", options, 5)).toHaveLength(5);
    });
});
