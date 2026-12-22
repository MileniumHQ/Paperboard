// The collections photos make up by themselves: trips from where home is, and
// the copies of one photo.
import { describe, expect, test } from "bun:test";
import { copiesOf, daysOf, tripsOf } from "../src/lib/collections";
import type { Photo } from "../src/lib/contract";

const CITIES = { montreal: [45.5, -73.57], laval: [45.6, -73.7], rome: [41.9, 12.5], florence: [43.77, 11.25], tokyo: [35.68, 139.69] } as const;
type City = keyof typeof CITIES;
const names = Object.keys(CITIES) as City[];
const photo = (date: string, city: City | null, more: Partial<Photo> = {}): Photo => ({
    place: "drive",
    path: `${date}.jpg`,
    size: 1,
    modified: 1,
    taken: Date.parse(`${date}T12:00:00Z`),
    width: 400,
    height: 300,
    added: 1,
    at: city && { latitude: CITIES[city][0], longitude: CITIES[city][1], city: names.indexOf(city) },
    camera: null,
    kinds: [],
    ...more,
});
/** `count` photos on each of these days, the last one taken first */
const on = (dates: string[], city: City | null, count = 1) => dates.flatMap((date) => Array.from({ length: count }, () => photo(date, city)));
const lastFirst = (...photos: Photo[][]) => photos.flat().sort((a, b) => b.taken - a.taken);
const trips = (photos: Photo[]) => tripsOf(photos).map(({ cities, photos: of }) => `${cities.map((id) => names[id]).join(" & ")}: ${of.length}`);

describe("Trips", () => {
    const home = on(["2024-01-05", "2024-02-05", "2024-03-05", "2024-05-02", "2024-07-30"], "montreal");

    test("are the days away from home, named after where most photos are", () => {
        const rome = on(["2024-05-10", "2024-05-11", "2024-05-14"], "rome", 4);
        const florence = on(["2024-05-15"], "florence", 5);
        expect(trips(lastFirst(home, rome, florence, on(["2024-06-20"], "laval", 9)))).toEqual(["rome & florence: 17"]);
    });

    test("one that comes home in between is two, and a few photos are none", () => {
        const twice = on(["2024-05-01", "2024-05-03"], "rome", 6);
        expect(trips(lastFirst(home, twice, on(["2024-06-01"], "tokyo", 5)))).toEqual(["rome: 6", "rome: 6"]);
        // someone else's photo at home, on a day of the trip
        const together = on(["2024-05-10", "2024-05-11"], "rome", 6);
        expect(trips(lastFirst(home, together, [photo("2024-05-10", "montreal", { taken: Date.parse("2024-05-10T20:00:00Z") })]))).toEqual(["rome: 12"]);
        // a week without a photo
        expect(trips(lastFirst(home, on(["2024-05-10", "2024-05-18"], "rome", 6)))).toEqual(["rome: 6", "rome: 6"]);
    });

    test("take along the photos that don't say where they were, but no screenshots", () => {
        const rome = on(["2024-05-10", "2024-05-12"], "rome", 4);
        expect(trips(lastFirst(home, rome, on(["2024-05-11", "2024-05-20"], null), [photo("2024-05-11", null, { kinds: ["screenshot"] })]))).toEqual(["rome: 9"]);
    });

    test("home moves with the people", () => {
        const moved = on(["2025-01-05", "2025-02-05", "2025-03-05", "2025-04-05", "2025-05-05", "2025-06-05", "2025-07-05"], "tokyo", 3);
        expect(trips(lastFirst(home, moved, on(["2025-06-20"], "montreal", 7)))).toEqual(["montreal: 7"]);
        // a year that has only just begun, away
        expect(trips(lastFirst(home, on(["2024-11-02", "2024-12-02"], "montreal"), on(["2024-12-31", "2025-01-01"], "rome", 4)))).toEqual(["rome: 8"]);
        expect(tripsOf(on(["2024-05-11"], null, 20))).toEqual([]);
    });
});

test("a day has its own photos, the last day first", () => {
    expect(daysOf(lastFirst(on(["2024-05-10"], null, 2), on(["2024-05-11"], null))).map(({ photos }) => photos.length)).toEqual([1, 2]);
});

test("copies are the same picture on two disks, the one that came first leading", () => {
    const one = photo("2024-05-10", null, { size: 500, added: 9 });
    const copy = { ...one, path: "backup/copy.jpg", added: 4 };
    expect(copiesOf([one, copy, { ...one, size: 501 }, photo("2024-05-11", null, { size: 500 })])).toEqual([[copy, one]]);
});
