// What the photos make up by themselves: the days and trips they were taken
// on, the places, and the ones there are twice. Everything is worked out from
// when, where and how each was taken, so it's the same in every window.
import type { Photo } from "./contract";

type Dated = Pick<Photo, "taken">;
type Placed = Pick<Photo, "taken" | "at" | "kinds">;

const DAY_MS = 24 * 60 * 60_000;
/** A date is the clock's where it was taken, kept as if that were UTC: so is its day. */
const dayOf = ({ taken }: Dated) => Math.floor(taken / DAY_MS);

const grouped = <T, K>(items: readonly T[], keyOf: (item: T) => K | null): Map<K, T[]> => {
    const groups = new Map<K, T[]>();
    for (const item of items) {
        const key = keyOf(item);
        if (key === null) continue;
        const group = groups.get(key);
        if (group) group.push(item);
        else groups.set(key, [item]);
    }
    return groups;
};
/** The key with the most of something; of two with as many, the first. */
const most = <K>(counts: Iterable<readonly [K, number]>): K | null => {
    let best: readonly [K, number] | null = null;
    for (const one of counts) if (best === null || one[1] > best[1]) best = one;
    return best && best[0];
};

/** The photos of each day, the last day first. `photos` have the last one taken first, here and below. */
export const daysOf = <T extends Dated>(photos: readonly T[]): { id: string; photos: T[] }[] => [...grouped(photos, dayOf)].map(([day, of]) => ({ id: String(day), photos: of }));

// ---------------------------------------------------------------- places

const EARTH_KM = 6371;
type Spot = NonNullable<Photo["at"]>;
/** How far two spots are from each other, in kilometers. */
export function distance(a: Pick<Spot, "latitude" | "longitude">, b: Pick<Spot, "latitude" | "longitude">): number {
    const rad = Math.PI / 180;
    const across = Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2 * Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad);
    return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2 + across)));
}

/** The photos of each city, the one with the most first. */
export const citiesOf = <T extends Placed>(photos: readonly T[]): { city: number; photos: T[] }[] =>
    [...grouped(photos, ({ at }) => at?.city ?? null)].map(([city, of]) => ({ city, photos: of })).sort((a, b) => b.photos.length - a.photos.length);

// ---------------------------------------------------------------- trips

/** farther from home than this is away */
const AWAY_KM = 80;
/** days without a photo that don't end a trip */
const QUIET_DAYS = 3;
/** fewer photos than this don't make one */
const LEAST_PHOTOS = 6;
/** a city with this part of a trip's photos is one it's named after, and there are at most two */
const NAMING_PART = 0.25;

export interface Trip<T> {
    id: string;
    /** the cities it's named after, the one with the most photos first */
    cities: number[];
    /** the last one taken first; also the ones that don't say where they were taken */
    photos: T[];
}

/** how many months before and after one say where home was then */
const HOME_MONTHS = 6;
const monthOf = ({ taken }: Dated) => new Date(taken).getUTCFullYear() * 12 + new Date(taken).getUTCMonth();
// about 20 km either way: a home is a town and what's around it, not a street
const areaOf = ({ latitude, longitude }: Spot) => `${Math.round(latitude * 5)} ${Math.round(longitude * 5)}`;

/** Where home was in each month with a photo that says where it was taken: where photos were taken in the most weeks around then, so a long trip isn't one. */
function homesOf(photos: readonly Placed[]): Map<number, Spot> {
    const months = new Map<number, Map<string, { spot: Spot; weeks: Set<number> }>>();
    for (const [month, of] of grouped(photos, (photo) => (photo.at ? monthOf(photo) : null))) {
        months.set(month, new Map([...grouped(of, ({ at }) => areaOf(at!))].map(([area, there]) => [area, { spot: there[0]!.at!, weeks: new Set(there.map((photo) => Math.floor(dayOf(photo) / 7))) }])));
    }
    return new Map(
        [...months.keys()].map((month) => {
            const weeks = new Map<string, number>();
            const spots = new Map<string, Spot>();
            for (let near = month - HOME_MONTHS; near <= month + HOME_MONTHS; near++) {
                for (const [area, there] of months.get(near) ?? []) {
                    weeks.set(area, (weeks.get(area) ?? 0) + there.weeks.size);
                    spots.set(area, there.spot);
                }
            }
            return [month, spots.get(most(weeks)!)!];
        }),
    );
}

/** Days in a row spent away from home, which moves when people do. */
export function tripsOf<T extends Placed>(photos: readonly T[]): Trip<T>[] {
    const homes = homesOf(photos);
    const trips: { first: number; last: number; placed: T[]; home: boolean }[] = [];
    let open: (typeof trips)[number] | null = null;
    // from the first photo on. Too long a silence ends a trip, and so does a day
    // of it at home; a photo from home alone doesn't, as not everyone went
    for (const photo of [...photos].reverse()) {
        if (!photo.at) continue;
        const day = dayOf(photo);
        if (distance(photo.at, homes.get(monthOf(photo))!) < AWAY_KM) {
            if (open) open.home = true;
        } else if (open && day - open.last <= (open.home ? 1 : QUIET_DAYS + 1)) {
            open.last = day;
            open.home = false;
            open.placed.push(photo);
        } else trips.push((open = { first: day, last: day, placed: [photo], home: false }));
    }
    return trips.reverse().flatMap(({ first, last, placed }) => {
        if (placed.length < LEAST_PHOTOS) return [];
        const cities = citiesOf(placed);
        const named = cities.filter(({ photos: of }, i) => i === 0 || of.length >= placed.length * NAMING_PART).slice(0, 2);
        const there = new Set(placed);
        // one that doesn't say where it was taken was taken there too; a screenshot is of no place
        const of = photos.filter((photo) => there.has(photo) || (!photo.at && !photo.kinds.includes("screenshot") && dayOf(photo) >= first && dayOf(photo) <= last));
        return [{ id: String(placed[0]!.taken), cities: named.map(({ city }) => city), photos: of }];
    });
}

// ---------------------------------------------------------------- the same photo twice

type Copy = Pick<Photo, "taken" | "size" | "width" | "height" | "added">;
/** What two copies of one file have in common. Two photos never have the same of all of these by chance. */
const sameOf = ({ taken, size, width, height }: Copy) => `${taken} ${size} ${width} ${height}`;

/** The photos there are more than once, each with its copies: the one that came first leads them. */
export const copiesOf = <T extends Copy>(photos: readonly T[]): T[][] => [...grouped(photos, sameOf).values()].filter((copies) => copies.length > 1).map((copies) => [...copies].sort((a, b) => a.added - b.added));
