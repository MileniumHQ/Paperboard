// The people and pets in every computer's photos. Each computer puts its own
// faces together; the page joins what they found: whoever has a name by who
// that is, the others by how alike they are. Names are told to every
// computer, and the last change wins, so one that was off catches up here.
import { batch, createEffect, createMemo, createSignal, on } from "solid-js";
import { newClientId } from "@mileniumhq/paperapi";
import { showError } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { t } from "./lang";
import { shortName, type FaceAt, type FaceGroup, type Person } from "./lib/contract";
import { fromText, MOST_EXAMPLES } from "./lib/examples";
import { sameOne } from "./lib/groups";
import { photoKey, type PhotoHere } from "./photos";
import { placeKey, placeOf, type Places } from "./places";
import { createReadEverywhere } from "./trash";

/** someone without a name shows once they're in this many photos */
const LEAST_PHOTOS = 3;

/** A face in a photo, by the photo's key. */
export interface FaceHere {
    photo: string;
    face: number;
}
const faceKey = ({ photo, face }: FaceHere) => `${photo}//${face}`;

/** Someone, named or not, and the photos they're in. */
export interface PersonHere {
    /** the person's; one without a name goes by a face of theirs */
    id: string;
    kind: Person["kind"];
    /** null while they have no name */
    person: Person | null;
    name: string;
    cover: FaceHere;
    examples: readonly string[];
    /** which of their faces is in each photo */
    faces: ReadonlyMap<string, FaceHere>;
    /** the last one taken first */
    photos: readonly PhotoHere[];
}

type Read = { key: string; computer: string; persons: Person[]; groups: FaceGroup[] };

export type PeopleHere = ReturnType<typeof createPeople>;

export function createPeople(places: Places, timeline: () => readonly PhotoHere[], recognized: () => boolean, shown: () => boolean) {
    // read once Photos is first shown, and kept for the next time
    const opened = createMemo<boolean>((was) => was || shown(), false);
    const wanted = () => opened() && recognized();

    const read = createReadEverywhere<Read>(
        places,
        async (computer) => [{ key: computer, computer, ...(await driveOn(computer).calls.people()) }],
        (computer, changed) => {
            const { events, onChanged } = driveOn(computer);
            const off = [events.peopleChanged(changed), onChanged(changed)];
            return () => off.forEach((stop) => stop());
        },
        wanted,
    );

    // turned off, no one is known, whatever was read before
    const items = () => (recognized() ? read.items() : []);

    // what was just said here, until the computers say the same
    const [said, setSaid] = createSignal<readonly Person[]>([]);
    /** who someone just became, by the id they had, until their computers know */
    const [became, setBecame] = createSignal<ReadonlyMap<string, string>>(new Map());
    // turned off, everyone is forgotten
    createEffect(on(recognized, (is) => is || batch(() => (setSaid([]), setBecame(new Map()))), { defer: true }));
    const persons = createMemo(() => {
        const last = new Map<string, Person>();
        for (const one of [...items().flatMap((of) => of.persons), ...said()]) if (one.changed > (last.get(one.id)?.changed ?? -1)) last.set(one.id, one);
        return last;
    });
    // each computer finds a person among its own faces, so it has to know the last of everyone
    const behind = createMemo(() => items().flatMap(({ computer, persons: known }) => [...persons().values()].filter((one) => (known.find(({ id }) => id === one.id)?.changed ?? -1) < one.changed).map((person) => ({ computer, person }))), [], {
        equals: (a, b) => a.length === b.length && a.every(({ computer, person }, i) => computer === b[i]!.computer && person.id === b[i]!.person.id && person.changed === b[i]!.person.changed),
    });
    createEffect(
        on(behind, (untold) => {
            for (const { computer, person } of untold) {
                driveOn(computer)
                    .calls.personSet({ person })
                    .catch((err: unknown) => showError(t("people.saveFailed"), err));
            }
        }),
    );

    interface Joined {
        person: Person | null;
        kind: Person["kind"];
        parts: { computer: string; group: FaceGroup }[];
        examples: Int8Array[];
    }
    const everyone = createMemo((): PersonHere[] => {
        const photos = new Map(timeline().map((photo, i) => [photo.key, { photo, i }]));
        const named = new Map<string, Joined>();
        const others: Joined[] = [];
        const parts = items().flatMap(({ computer, groups }) => groups.map((group) => ({ computer, group })));
        const hereOf = (computer: string, { place, path, face }: FaceAt): FaceHere => ({ photo: photoKey(placeKey(computer, place), path), face });
        // the biggest first: the others join them
        for (const part of parts.sort((a, b) => b.group.faces.length - a.group.faces.length)) {
            const { group, computer } = part;
            const id = group.person ?? faceKey(hereOf(computer, group.cover));
            const who = persons().get(became().get(id) ?? id);
            if (who && !who.deleted) {
                const joined = named.get(who.id);
                if (joined) joined.parts.push(part);
                else named.set(who.id, { person: who, kind: who.kind, parts: [part], examples: [] });
                continue;
            }
            const examples = group.examples.map(fromText);
            const same = others.find((one) => one.kind === group.kind && !one.parts.some((of) => of.computer === computer) && sameOne(group.kind, one.examples, examples));
            if (same) same.parts.push(part);
            else others.push({ person: null, kind: group.kind, parts: [part], examples });
        }
        const madeOf = ({ person, kind, parts: of }: Joined): PersonHere | null => {
            const faces = new Map<string, FaceHere>();
            for (const { computer, group } of of) {
                for (const face of group.faces) {
                    const here = hereOf(computer, face);
                    if (photos.has(here.photo)) faces.set(here.photo, here);
                }
            }
            const shown = [...faces.keys()].map((key) => photos.get(key)!).sort((a, b) => a.i - b.i).map(({ photo }) => photo);
            const covers = of.map(({ computer, group }) => ({ ...hereOf(computer, group.cover), sure: group.cover.sure })).filter(({ photo }) => photos.has(photo));
            const cover = covers.reduce<(typeof covers)[number] | null>((best, one) => (best && best.sure >= one.sure ? best : one), null) ?? [...faces.values()][0];
            if (!cover || (!person && shown.length < LEAST_PHOTOS)) return null;
            return { id: person?.id ?? faceKey(cover), kind, person, name: person?.name ?? "", cover: { photo: cover.photo, face: cover.face }, examples: of.flatMap(({ group }) => group.examples).slice(0, MOST_EXAMPLES), faces, photos: shown };
        };
        return [...named.values(), ...others].flatMap((one) => madeOf(one) ?? []).sort((a, b) => Number(b.name !== "") - Number(a.name !== "") || b.photos.length - a.photos.length || (a.id < b.id ? -1 : 1));
    });

    /** Keeps what a person is now, on every computer that can be asked: `behind` tells the others once they're back. */
    function keep(of: PersonHere, change: Partial<Pick<Person, "name" | "hidden" | "deleted" | "examples">>): Person {
        const before = of.person ?? { id: newClientId("person"), kind: of.kind, name: "", hidden: false, changed: 0, deleted: false, examples: [...of.examples] };
        const next: Person = { ...before, ...change, changed: Math.max(Date.now(), before.changed + 1) };
        batch(() => {
            if (!of.person) become(of, next.id);
            setSaid((was) => [...was.filter(({ id }) => id !== next.id), next]);
        });
        return next;
    }
    const become = (of: PersonHere, id: string) => setBecame((was) => new Map([...was, [of.person?.id ?? faceKey(of.cover), id]]));

    return {
        /** the ones that show, those with a name first */
        shown: createMemo(() => everyone().filter(({ person }) => !person?.hidden)),
        hidden: createMemo(() => everyone().filter(({ person }) => person?.hidden)),
        /** One by their id, or by one of their faces: what someone had for an id before they got a name. */
        find(id: string): PersonHere | null {
            const now = became().get(id) ?? id;
            return everyone().find((one) => one.id === now) ?? everyone().find((one) => [...one.faces.values()].some((face) => faceKey(face) === id)) ?? null;
        },
        failed: read.failed,
        /** Gives them a name. */
        name: (of: PersonHere, name: string) => void keep(of, { name }),
        /** They're the same as another, who has a name. */
        merge(of: PersonHere, into: PersonHere): void {
            // some of each: a baby and a grown-up are far apart
            const half = Math.ceil(MOST_EXAMPLES / 2);
            const own = into.person?.examples ?? into.examples;
            batch(() => {
                become(of, into.id);
                keep(into, { examples: [...of.examples.slice(0, half), ...own].slice(0, MOST_EXAMPLES) });
                if (of.person) keep(of, { deleted: true });
            });
        },
        /** Takes the name away: their faces are someone's without a name again. */
        unname: (of: PersonHere) => void keep(of, { deleted: true }),
        hide: (of: PersonHere, hidden: boolean) => void keep(of, { hidden }),
        /** These photos of them are of someone else. */
        async notThem(of: PersonHere, photos: readonly PhotoHere[]) {
            if (!of.person) return;
            try {
                for (const { key, placeKey: at, path } of photos) {
                    const face = of.faces.get(key);
                    const { computer, place } = placeOf(at);
                    if (face) await driveOn(computer).calls.faceNot({ place, path, face: face.face, person: of.person.id });
                }
            } catch (err) {
                showError(t("people.notFailed", { name: shortName(of.name) }), err);
            }
        },
    };
}
