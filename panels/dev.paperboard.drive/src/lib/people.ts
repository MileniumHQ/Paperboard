// The people and pets in this computer's photos. The faces found in each
// photo are kept as numbers; from those, and from the few faces of everyone
// who was given a name, which are whose is worked out again whenever either
// changes. So a name holds for new photos, and for another computer's.
import path from "node:path";
import type { GroupJob } from "../groupWorker";
import type { FaceAt, FaceGroup, Person, Photo } from "./contract";
import { fromText, toText } from "./examples";
import { FACE_NUMBERS, PET_NUMBERS } from "./faceModel";
import type { Face } from "./faces";
import { examplesOf, type Kind } from "./groups";
import { KeptList } from "./kept";
import { isMark, markKey, Marks, type Mark } from "./marks";
import { versionKey, type PhotoVersion } from "./pictures";
import { Records } from "./records";
import type { Thread } from "./thread";
import { t } from "../lang";

// ---------------------------------------------------------------- the faces of each photo

type FoundFace = Pick<Face, "kind" | "box" | "sure" | "numbers"> & {
    /** which one among its photo's */
    face: number;
};

const KINDS: readonly Kind[] = ["person", "cat", "dog"];
const HEAD_BYTES = 11;
const PART = 0xffff;

function recordOf({ kind, box, sure, numbers }: Face, face: number): Buffer {
    const head = Buffer.alloc(HEAD_BYTES);
    head.set([face, KINDS.indexOf(kind), Math.round(sure * 255)]);
    [box.left, box.top, box.width, box.height].forEach((part, i) => head.writeUInt16LE(Math.round(part * PART), 3 + i * 2));
    return Buffer.concat([head, new Uint8Array(numbers.buffer, numbers.byteOffset, numbers.length)]);
}
function faceOf(record: Buffer): FoundFace {
    const [left, top, width, height] = [3, 5, 7, 9].map((at) => record.readUInt16LE(at) / PART);
    return {
        face: record[0]!,
        kind: KINDS[record[1]!]!,
        sure: record[2]! / 255,
        box: { left: left!, top: top!, width: width!, height: height! },
        numbers: new Int8Array(record.buffer, record.byteOffset + HEAD_BYTES, record.length - HEAD_BYTES) as Int8Array<ArrayBuffer>,
    };
}

/** People and pets are described by as many numbers as their models give: each has its own files. */
class Faces {
    private readonly people: Records;
    private readonly pets: Records;
    constructor(dir: string) {
        this.people = new Records(path.join(dir, "people"), HEAD_BYTES + FACE_NUMBERS);
        this.pets = new Records(path.join(dir, "pets"), HEAD_BYTES + PET_NUMBERS);
    }

    async add(place: string, key: string, faces: readonly Face[]): Promise<void> {
        const records = faces.map((face, i) => ({ person: face.kind === "person", record: recordOf(face, i) }));
        await this.people.add(place, key, records.flatMap(({ person, record }) => (person ? [record] : [])));
        await this.pets.add(place, key, records.flatMap(({ person, record }) => (person ? [] : [record])));
    }

    /** The faces in each photo, by its version's key. */
    async all(place: string): Promise<Map<string, FoundFace[]>> {
        const found = new Map<string, FoundFace[]>();
        for (const records of [await this.people.all(place), await this.pets.all(place)]) {
            for (const [key, of] of records) {
                // a photo a stop had looked at again has its faces twice, the same ones
                const each = new Map(of.map((record) => [record[0]!, faceOf(record)]));
                found.set(key, [...(found.get(key) ?? []), ...each.values()]);
            }
        }
        return found;
    }

    async keep(place: string, keys: ReadonlySet<string>): Promise<void> {
        await this.people.keep(place, keys);
        await this.pets.keep(place, keys);
    }

    async clear(): Promise<void> {
        await this.people.clear();
        await this.pets.clear();
    }
}

// ---------------------------------------------------------------- whose they are

/** A face that isn't a person's, whatever it looks like. */
interface Not extends Mark {
    face: number;
    person: string;
}
const isNot = (one: unknown): one is Not => isMark(one) && typeof (one as Not).face === "number" && typeof (one as Not).person === "string";
const notKey = ({ person, face, ...mark }: Not) => JSON.stringify([person, face, markKey(mark)]);

const words = {
    cannotRead: (file: string, error: string) => t("errors.peopleCannotRead", { file, error }),
    unreadIn: (file: string, error: string) => t("errors.peopleUnreadIn", { file, error }),
};

class Nots extends Marks<Not> {
    constructor(file: string, onUnread: (error: Error | null) => void) {
        super({ file, ...words, isKept: isNot, key: notKey, onUnread });
    }
    add = (one: Not): Promise<boolean> => this.kept.change((kept) => [one, ...kept]);
    clear = (): Promise<boolean> => this.kept.change(() => []);
    all = () => this.kept.all();
}

const isPerson = (one: unknown): one is Person => {
    const { id, kind, name, hidden, changed, deleted, examples } = (one ?? {}) as Partial<Person>;
    return typeof id === "string" && KINDS.includes(kind!) && typeof name === "string" && typeof hidden === "boolean" && typeof changed === "number" && typeof deleted === "boolean" && Array.isArray(examples) && examples.every((example) => typeof example === "string");
};

export interface PeopleOptions {
    /** a folder of the panel's data for its files */
    dir: string;
    thread: Thread<GroupJob, (string | number | null)[]>;
    /** the photos that are here now */
    photos: () => Promise<readonly Photo[]>;
    /** when recognizing was last turned on or off: what was said of someone before that is forgotten */
    since: () => number;
    /** a file of names can't be read, with why; or all can again (null) */
    onUnread?: (error: Error | null) => void;
}

/** A group of fewer faces than this is told to no page: with another computer's, it still wouldn't be shown. */
const LEAST_FACES = 2;

export class People {
    /** the faces someone said aren't a person's: they follow their photos */
    readonly nots: Nots;
    private readonly faces: Faces;
    private readonly persons: KeptList<Person>;
    private readonly unread = new Map<"nots" | "persons", Error>();
    /** what the groups were last, until something changes */
    private groups: Promise<FaceGroup[]> | null = null;

    constructor(private readonly options: PeopleOptions) {
        const { dir, onUnread } = options;
        const heard = (which: "nots" | "persons") => (error: Error | null) => {
            if (error) this.unread.set(which, error);
            else this.unread.delete(which);
            onUnread?.([...this.unread.values()][0] ?? null);
        };
        this.faces = new Faces(path.join(dir, "photo-faces"));
        this.nots = new Nots(path.join(dir, "not-people.json"), heard("nots"));
        this.persons = new KeptList<Person>({ file: path.join(dir, "people.json"), ...words, isKept: isPerson, key: ({ id }) => id, onUnread: heard("persons") });
    }

    async open(): Promise<void> {
        const opened = await Promise.allSettled([this.persons.open(), this.nots.open()]);
        for (const one of opened) if (one.status === "rejected") throw one.reason;
    }

    get unreadable(): boolean {
        return this.unread.size > 0;
    }

    /** Photos came, went or changed, or a face was found: whose each is has to be worked out again. */
    stale(): void {
        this.groups = null;
    }

    async add(place: string, photo: PhotoVersion, faces: readonly Face[]): Promise<void> {
        await this.faces.add(place, versionKey(photo), faces);
        if (faces.length > 0) this.stale();
    }

    keep(place: string, photos: readonly PhotoVersion[]): Promise<void> {
        this.stale();
        return this.faces.keep(place, new Set(photos.map(versionKey)));
    }

    /** Forgets every face, and everyone's name with them. */
    async clear(): Promise<void> {
        await this.faces.clear();
        await this.persons.change(() => []);
        await this.nots.clear();
        this.stale();
    }

    async list(): Promise<{ persons: Person[]; groups: FaceGroup[] }> {
        return { persons: [...(await this.persons.all())], groups: await (this.groups ??= this.group()) };
    }

    /** What a person is now, unless this computer knows of a later change, or was told to forget them since. */
    async set(person: Person): Promise<boolean> {
        if (person.changed <= this.options.since()) return false;
        const changed = await this.persons.change((kept) => {
            const known = kept.find(({ id }) => id === person.id);
            return known && known.changed >= person.changed ? [...kept] : [person, ...kept.filter(({ id }) => id !== person.id)];
        });
        if (changed) this.stale();
        return changed;
    }

    async not({ place, path: file, face }: FaceAt, person: string): Promise<boolean> {
        const changed = await this.nots.add({ place, path: file, face, person });
        if (changed) this.stale();
        return changed;
    }

    /** Where a face is in its photo. */
    async boxOf(place: string, photo: PhotoVersion, face: number): Promise<Face["box"]> {
        const box = (await this.faces.all(place)).get(versionKey(photo))?.find((one) => one.face === face)?.box;
        if (!box) throw new Error(t("errors.noFace", { name: photo.path }));
        return box;
    }

    private async group(): Promise<FaceGroup[]> {
        try {
            const photos = await this.options.photos();
            const nots = new Map<string, string[]>();
            const at = ({ place, path: file, face }: FaceAt) => JSON.stringify([place, file, face]);
            for (const { person, trash, ...face } of await this.nots.all()) if (!trash) nots.set(at(face), [...(nots.get(at(face)) ?? []), person]);
            const faces: (FoundFace & FaceAt & { not: string[] })[] = [];
            for (const place of new Set(photos.map((photo) => photo.place))) {
                const found = await this.faces.all(place);
                for (const photo of photos) {
                    if (photo.place !== place) continue;
                    for (const face of found.get(versionKey(photo)) ?? []) faces.push({ ...face, place, path: photo.path, not: nots.get(at({ place, path: photo.path, face: face.face })) ?? [] });
                }
            }
            const known = (await this.persons.all()).filter(({ deleted }) => !deleted).map(({ id, kind, examples }) => ({ id, kind, examples: examples.map(fromText) }));
            if (faces.length === 0) return [];
            const whose = await this.options.thread.ask({ faces: faces.map(({ kind, numbers, not }) => ({ kind, numbers: Int8Array.from(numbers), not })), known });
            const groups = new Map<string | number, typeof faces>();
            faces.forEach((face, i) => {
                const of = whose[i];
                if (of == null) return;
                const group = groups.get(of);
                if (group) group.push(face);
                else groups.set(of, [face]);
            });
            return [...groups].flatMap(([of, members]): FaceGroup[] => {
                if (typeof of === "number" && members.length < LEAST_FACES) return [];
                const only = ({ place, path: file, face }: FaceAt): FaceAt => ({ place, path: file, face });
                const [cover] = [...members].sort((a, b) => showing(b) - showing(a));
                return [{ person: typeof of === "string" ? of : null, kind: members[0]!.kind, examples: examplesOf(members).map(({ numbers }) => toText(numbers)), cover: { ...only(cover!), sure: showing(cover!) }, faces: members.map(only) }];
            });
        } catch (err) {
            // the next one who asks has it tried again
            this.stale();
            throw err;
        }
    }
}

/** How well a face shows whose it is: a sure one that fills a fair part of its photo. */
const showing = ({ sure, box }: FoundFace) => sure * Math.min(1, Math.sqrt(box.width * box.height) * 4);
