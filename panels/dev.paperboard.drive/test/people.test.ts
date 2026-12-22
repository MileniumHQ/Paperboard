// People and pets: whose the faces in this computer's photos are, once some
// have a name, and what someone says of them.
import { describe, expect, test } from "bun:test";
import type { GroupJob } from "../src/groupWorker";
import type { Person, Photo } from "../src/lib/contract";
import { toText } from "../src/lib/examples";
import { FACE_NUMBERS } from "../src/lib/faceModel";
import type { Face } from "../src/lib/faces";
import { groupFaces } from "../src/lib/groups";
import { People } from "../src/lib/people";
import type { Thread } from "../src/lib/thread";
import { openDrive } from "./helpers/drive";

const photoOf = (path: string): Photo => ({ place: "drive", path, size: 10, modified: 1, taken: 1, width: 800, height: 600, added: 1, at: null, camera: null, kinds: [] });
/** What someone looks like: each of these is as far from the others as can be. */
const looks = (who: number) => Int8Array.from({ length: FACE_NUMBERS }, (_, i) => (i === who ? 127 : 0));
const face = (who: number, width = 0.2): Face => ({ kind: "person", box: { left: 0.1, top: 0.2, width, height: 0.3 }, sure: 0.9, numbers: looks(who) });

async function setup() {
    const { outside } = await openDrive();
    const here = { photos: [] as Photo[], since: 1 };
    const start = async () => {
        const people = new People({ dir: outside, thread: { ask: async ({ faces, known }: GroupJob) => groupFaces(faces, known) } as unknown as Thread<GroupJob, (string | number | null)[]>, photos: async () => here.photos, since: () => here.since });
        await people.open();
        return people;
    };
    const people = await start();
    const add = async (path: string, ...faces: Face[]) => {
        here.photos.push(photoOf(path));
        await people.add("drive", photoOf(path), faces);
    };
    /** who has faces in which photos */
    const groups = async (of = people) => Object.fromEntries((await of.list()).groups.map((group) => [group.person ?? "", group.faces.map(({ path }) => path)]));
    const mia = (more: Partial<Person> = {}): Person => ({ id: "mia", kind: "person", name: "Mia", hidden: false, changed: 5, deleted: false, examples: [toText(looks(1))], ...more });
    return { start, people, add, here, groups, mia };
}

describe("People", () => {
    test("a name finds its faces, in new photos too, and is there after a restart", async () => {
        const { start, people, add, groups, mia } = await setup();
        await add("a.jpg", face(2), face(1));
        await add("b.jpg", face(1, 0.5));
        expect(await groups()).toEqual({ "": ["a.jpg", "b.jpg"] });
        await people.set(mia());
        await add("c.jpg", face(1));
        expect(await groups()).toEqual({ mia: ["a.jpg", "b.jpg", "c.jpg"] });
        expect(await groups(await start())).toEqual({ mia: ["a.jpg", "b.jpg", "c.jpg"] });
        // the biggest face shows her, and says where it is
        const [group] = (await people.list()).groups;
        expect(group!.cover).toMatchObject({ path: "b.jpg", face: 0 });
        expect((await people.boxOf("drive", photoOf("b.jpg"), 0)).width).toBeCloseTo(0.5, 3);
        await expect(people.boxOf("drive", photoOf("b.jpg"), 7)).rejects.toThrow();
    });

    test("the last change to someone wins, and without a name the faces are nobody's again", async () => {
        const { people, add, groups, mia } = await setup();
        await add("a.jpg", face(1));
        await add("b.jpg", face(1));
        expect(await people.set(mia({ deleted: true, changed: 9 }))).toBe(true);
        // a computer that was off says what was true before
        expect(await people.set(mia())).toBe(false);
        expect(await groups()).toEqual({ "": ["a.jpg", "b.jpg"] });
    });

    test("a photo that isn't theirs stays away from them, wherever it moves", async () => {
        const { people, add, here, groups, mia } = await setup();
        await add("a.jpg", face(1));
        await add("b.jpg", face(1));
        await people.set(mia());
        await people.not({ place: "drive", path: "b.jpg", face: 0 }, "mia");
        expect(await groups()).toEqual({ mia: ["a.jpg"] });
        await people.nots.moved({ place: "drive", path: "b.jpg" }, { place: "drive", path: "c.jpg" });
        here.photos = [photoOf("a.jpg")];
        await add("c.jpg", face(1));
        expect(await groups()).toEqual({ mia: ["a.jpg"] });
    });

    test("photos that went take their faces along, and turned off, nothing is left", async () => {
        const { people, add, here, groups, mia } = await setup();
        await add("a.jpg", face(1));
        await add("b.jpg", face(1));
        await people.set(mia());
        here.photos = [photoOf("a.jpg")];
        await people.keep("drive", here.photos);
        expect(await groups()).toEqual({ mia: ["a.jpg"] });
        here.since = 7;
        await people.clear();
        expect(await people.list()).toEqual({ persons: [], groups: [] });
        // another computer that hasn't heard yet still knows her
        expect(await people.set(mia())).toBe(false);
        expect((await people.list()).persons).toEqual([]);
    });
});
