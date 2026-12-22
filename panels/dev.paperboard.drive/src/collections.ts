// What Collections shows, and what a search knows by name: the albums, the
// people and pets, and all that photos make up by themselves, of every
// computer together. Each is a name and its photos, so each opens, and is
// found, the same way.
import { createEffect, createMemo, createSignal, on } from "solid-js";
import { showError } from "@mileniumhq/paperui";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { driveOn } from "./client";
import { t } from "./lang";
import { citiesOf, copiesOf, daysOf, tripsOf } from "./lib/collections";
import { wallClock, type City, type Photo, type Topic } from "./lib/contract";
import type { Language, Named } from "./lib/photoQuery";
import type { PeopleHere, PersonHere } from "./people";
import { photoKey, type Album, type PhotoHere, type PhotosHere } from "./photos";
import { placeKey, type Places } from "./places";
import type { RecognitionHere } from "./recognition";
import type { Stars } from "./stars";
import { createReadEverywhere } from "./trash";

export type SectionId = "days" | "people" | "albums" | "trips" | "places" | "kinds" | "more";

export interface Collection {
    id: string;
    section: SectionId;
    name: string;
    /** beside the name: when it was, or where it is */
    note?: string;
    icon: string;
    /** the last one taken first, unless `ordered` */
    photos: readonly PhotoHere[];
    /** the photos have an order of their own, and aren't shown by month */
    ordered?: boolean;
    album?: Album;
    person?: PersonHere;
}

export const sectionName: Record<SectionId, () => string> = {
    days: () => t("collections.days"),
    people: () => t("people.label"),
    albums: () => t("albums.label"),
    trips: () => t("collections.trips"),
    places: () => t("collections.places"),
    kinds: () => t("kinds.label"),
    more: () => t("collections.more"),
};
/** What someone is called: the ones without a name too, for what's read aloud and titles. */
export const personName = ({ name, kind }: PersonHere) => name || (kind === "person" ? t("people.someone") : t("people.aPet"));

export const pageLanguage = () => currentLanguage().slice(0, 2) as Language;

const DAY_MS = 24 * 60 * 60_000;
/** Recent Days are at most this many */
const MOST_DAYS = 60;
/** Recently Added goes back this far */
const ADDED_MS = 30 * DAY_MS;

const KINDS: { kind: Photo["kinds"][number]; name: () => string; icon: string }[] = [
    { kind: "selfie", name: () => t("kinds.selfies"), icon: "account_box" },
    { kind: "portrait", name: () => t("kinds.portraits"), icon: "filter_vintage" },
    { kind: "panorama", name: () => t("kinds.panoramas"), icon: "panorama_horizontal" },
    { kind: "screenshot", name: () => t("kinds.screenshots"), icon: "screenshot" },
];
const TOPIC_LOOKS: Record<Topic, { name: () => string; icon: string }> = {
    receipts: { name: () => t("topics.receipts"), icon: "receipt_long" },
    documents: { name: () => t("topics.documents"), icon: "description" },
    handwriting: { name: () => t("topics.handwriting"), icon: "draw" },
    illustrations: { name: () => t("topics.illustrations"), icon: "palette" },
    qrCodes: { name: () => t("topics.qrCodes"), icon: "qr_code" },
    maps: { name: () => t("topics.maps"), icon: "map" },
};

const dateText = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(currentLanguage(), { ...options, timeZone: "UTC" });
const capital = (text: string) => text.charAt(0).toLocaleUpperCase(currentLanguage()) + text.slice(1);

/** "Today", "Yesterday", "Saturday", then "Sat, Jul 19", with the year once it's another. */
function dayName(taken: number, now: number): string {
    const ago = Math.floor(now / DAY_MS) - Math.floor(taken / DAY_MS);
    if (ago === 0 || ago === 1) return capital(new Intl.RelativeTimeFormat(currentLanguage(), { numeric: "auto" }).format(-ago, "day"));
    if (ago > 0 && ago < 7) return capital(dateText({ weekday: "long" }).format(taken));
    const sameYear = new Date(taken).getUTCFullYear() === new Date(now).getUTCFullYear();
    return capital(dateText({ weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }).format(taken));
}

export type CollectionsHere = ReturnType<typeof createCollections>;

export function createCollections(places: Places, photos: PhotosHere, people: PeopleHere, recognition: RecognitionHere, stars: Stars, wanted: () => boolean) {
    const { timeline } = photos;

    // ---------------------------------------------------------------- what the cities are called
    const cityIds = createMemo(() => citiesOf(timeline()).map(({ city }) => city));
    const [cities, setCities] = createSignal<ReadonlyMap<number, City>>(new Map());
    const unknown = createMemo(() => (wanted() ? cityIds().filter((id) => !cities().has(id)).sort((a, b) => a - b).join(" ") : ""));
    createEffect(
        on([unknown, () => places.here()], ([ids, here]) => {
            if (ids === "" || here === null) return;
            driveOn(here)
                .calls.cities({ ids: ids.split(" ").map(Number), language: pageLanguage() })
                .then((found) => setCities((known) => new Map([...known, ...found.map((city) => [city.id, city] as const)])))
                .catch((err: unknown) => showError(t("collections.citiesFailed"), err));
        }),
    );
    const countryNames = (code: string, language: string) => new Intl.DisplayNames(language, { type: "region" }).of(code) ?? code;

    // ---------------------------------------------------------------- what they show, once they're looked at
    const topics = createReadEverywhere(
        places,
        async (computer) => (await driveOn(computer).calls.photoTopics()).map(({ topic, photos: of }) => ({ key: `${computer}/${topic}`, topic, photos: of.map(({ place, path }) => photoKey(placeKey(computer, place), path)) })),
        (computer, changed) => {
            const { events, onChanged } = driveOn(computer);
            const off = [events.peopleChanged(changed), onChanged(changed)];
            return () => off.forEach((stop) => stop());
        },
        () => wanted() && recognition.on(),
    );

    // ---------------------------------------------------------------- the collections
    const days = createMemo(() => {
        const now = wallClock(Date.now());
        return daysOf(timeline().filter(({ kinds }) => !kinds.includes("screenshot"))).slice(0, MOST_DAYS).map(({ id, photos: of }): Collection => ({ id: `day:${id}`, section: "days", name: dayName(of[0]!.taken, now), icon: "calendar_today", photos: of }));
    });
    const persons = createMemo(() => {
        const of = (person: PersonHere): Collection => ({ id: `person:${person.id}`, section: "people", name: person.name, icon: person.kind === "person" ? "person" : "pets", photos: person.photos, person });
        return people.shown().filter(({ photos: shown }) => shown.length > 0).map(of);
    });
    const albums = createMemo(() => photos.albums().map((album): Collection => ({ id: `album:${album.id}`, section: "albums", name: album.name, icon: "photo_album", photos: album.photos, album })));
    const madeTrips = createMemo(() => tripsOf(timeline()));
    const trips = createMemo(() =>
        madeTrips().flatMap(({ id, cities: named, photos: of }): Collection[] => {
            const names = named.flatMap((city) => cities().get(city)?.name ?? []);
            // their cities' names are still being asked for
            if (names.length === 0) return [];
            return [{ id: `trip:${id}`, section: "trips", name: names.length === 2 ? t("collections.twoCities", { one: names[0]!, other: names[1]! }) : names[0]!, note: dateText({ month: "short", day: "numeric", year: "numeric" }).formatRange(of.at(-1)!.taken, of[0]!.taken), icon: "luggage", photos: of }];
        }),
    );
    const inCities = createMemo(() =>
        citiesOf(timeline()).flatMap(({ city: id, photos: of }): (Collection & { city: City })[] => {
            const city = cities().get(id);
            return city ? [{ id: `city:${id}`, section: "places", name: city.name, note: [city.region === city.name ? "" : city.region, countryNames(city.country, currentLanguage())].filter(Boolean).join(", "), icon: "location_on", photos: of, city }] : [];
        }),
    );
    const kinds = createMemo(() => KINDS.map(({ kind, name, icon }): Collection => ({ id: `kind:${kind}`, section: "kinds", name: name(), icon, photos: timeline().filter((photo) => photo.kinds.includes(kind)) })).filter(({ photos: of }) => of.length > 0));
    const copies = createMemo(() => copiesOf(timeline()));
    const more = createMemo((): Collection[] => {
        const starred = new Set(stars.items().map(({ key }) => key));
        const since = Date.now() - ADDED_MS;
        const shows = new Map<Topic, Set<string>>();
        for (const { topic, photos: of } of topics.items()) shows.set(topic, new Set([...(shows.get(topic) ?? []), ...of]));
        const all: Collection[] = [
            { id: "starred", section: "more", name: t("sidebar.starred"), icon: "star", photos: timeline().filter(({ key }) => starred.has(key)) },
            { id: "added", section: "more", name: t("collections.added"), icon: "download_done", photos: timeline().filter(({ added }) => added >= since).sort((a, b) => b.added - a.added), ordered: true },
            { id: "copies", section: "more", name: t("collections.copies"), icon: "content_copy", photos: copies().flat(), ordered: true },
            ...[...shows].map(([topic, of]): Collection => ({ id: `topic:${topic}`, section: "more", name: TOPIC_LOOKS[topic].name(), icon: TOPIC_LOOKS[topic].icon, photos: timeline().filter(({ key }) => of.has(key)) })),
        ];
        return all.filter(({ photos: of }) => of.length > 0);
    });

    const sections = createMemo((): { id: SectionId; items: readonly Collection[] }[] => [
        { id: "days", items: days() },
        { id: "people", items: persons() },
        { id: "albums", items: albums() },
        { id: "trips", items: trips() },
        { id: "places", items: inCities() },
        { id: "kinds", items: kinds() },
        { id: "more", items: more() },
    ]);

    // ---------------------------------------------------------------- what a search knows by name
    const known = createMemo(() => {
        const found: (Named & { photos: readonly PhotoHere[] })[] = [];
        const add = (id: string, names: readonly string[], of: readonly PhotoHere[]) => found.push({ id, names: names.filter(Boolean), photos: of });
        for (const { id, name, photos: of } of [...persons(), ...albums(), ...kinds(), ...more()]) if (name) add(id, [name], of);
        const wider = new Map<string, { names: string[]; photos: PhotoHere[] }>();
        const widen = (id: string, names: string[], of: readonly PhotoHere[]) => {
            const one = wider.get(id) ?? { names, photos: [] };
            one.photos.push(...of);
            wider.set(id, one);
        };
        for (const { id, city, photos: of } of inCities()) {
            add(id, [city.name, ...city.also], of);
            if (city.region) widen(`region:${city.country} ${city.region}`, [city.region], of);
            widen(`country:${city.country}`, [...new Set([countryNames(city.country, currentLanguage()), countryNames(city.country, "en")])], of);
        }
        for (const photo of timeline()) if (photo.camera) widen(`camera:${photo.camera}`, [photo.camera], [photo]);
        for (const [id, one] of wider) add(id, one.names, one.photos);
        return found;
    });

    return {
        sections,
        find: (id: string): Collection | null => {
            const person = id.startsWith("person:") ? people.find(id.slice("person:".length)) : null;
            const of = person ? `person:${person.id}` : id;
            for (const { items } of sections()) for (const one of items) if (one.id === of) return one;
            return null;
        },
        /** the names a search knows, each with its photos */
        known,
        /** of each photo there are more of, all but the one to keep */
        extraCopies: () => copies().flatMap((of) => of.slice(1)),
        cityOf: (photo: Photo) => cities().get(photo.at?.city ?? -1) ?? null,
        failed: topics.failed,
    };
}
