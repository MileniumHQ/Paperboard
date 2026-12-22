import { describe, expect, test } from "bun:test";
import { examplesOf, groupFaces, sameOne, type GroupedFace, type Known } from "../src/lib/groups";

/** A face that is so much of each of some directions, which are all unlike each other. */
function looks(parts: Record<number, number>): Int8Array {
    const numbers = new Int8Array(128);
    for (const [axis, part] of Object.entries(parts)) numbers[Number(axis)] = Math.round(part * 127);
    return numbers;
}
/** The `n`th photo of someone: mostly them, a little of its own. */
const photo = (who: number, n: number) => looks({ [who]: 1, [64 + ((who * 7 + n) % 64)]: 0.4 });
const person = (numbers: Int8Array, not: string[] = []): GroupedFace => ({ kind: "person", numbers, not });
const known = (id: string, who: number): Known => ({ id, kind: "person", examples: [photo(who, 0), photo(who, 1), photo(who, 2)] });

describe("grouping faces", () => {
    test("puts each one's faces together, the same way every time", () => {
        const faces = [photo(1, 0), photo(2, 0), photo(1, 1), photo(3, 0), photo(2, 1)].map((numbers) => person(numbers));
        const groups = groupFaces(faces, []);
        expect(groups).toEqual([0, 1, 0, 2, 1]);
        expect(groupFaces(faces, [])).toEqual(groups);
    });

    test("one face that looks like two people doesn't make them one", () => {
        const faces = [photo(1, 0), photo(1, 1), photo(1, 2), looks({ 1: 0.7, 2: 0.7 }), photo(2, 0), photo(2, 1), photo(2, 2)].map((numbers) => person(numbers));
        const groups = groupFaces(faces, []);
        expect(groups[0]).not.toBe(groups[4]!);
    });

    test("never puts a pet with a person", () => {
        expect(groupFaces([person(photo(1, 0)), { kind: "dog", numbers: photo(1, 0), not: [] }], [])).toEqual([0, 1]);
    });

    test("gives named people their new faces, but not one a person said isn't theirs", () => {
        const faces = [person(photo(1, 5)), person(photo(1, 6), ["sam"]), person(photo(2, 5))];
        expect(groupFaces(faces, [known("sam", 1)])).toEqual(["sam", 0, 1]);
    });

    test("leaves out a face that is as near to one named person as to another", () => {
        expect(groupFaces([person(looks({ 1: 0.7, 2: 0.7 }))], [known("sam", 1), known("alex", 2)])).toEqual([null]);
    });

    test("finds everyone among more faces than it compares all with all", () => {
        const faces = Array.from({ length: 6000 }, (_, i) => person(looks({ [i % 60]: 1, [64 + (i % 64)]: 0.4 })));
        const groups = groupFaces(faces, []);
        expect(groups).toEqual(faces.map((_, i) => i % 60));
    });
});

describe("standing for a group", () => {
    test("takes a few of its faces, and none that is unlike the rest", () => {
        const faces = [...Array.from({ length: 30 }, (_, n) => ({ numbers: photo(1, n) })), { numbers: photo(2, 0) }];
        const examples = examplesOf(faces);
        expect(examples.length).toBe(8);
        expect(examples).not.toContain(faces[30]!);
    });

    test("tells whether two computers' groups are the same one", () => {
        const of = (who: number, from: number) => [0, 1, 2].map((n) => photo(who, from + n));
        expect(sameOne("person", of(1, 0), of(1, 10))).toBe(true);
        expect(sameOne("person", of(1, 0), of(2, 10))).toBe(false);
    });
});
