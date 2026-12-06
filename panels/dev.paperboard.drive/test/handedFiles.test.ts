import { describe, expect, test } from "bun:test";
import { isHandedFiles } from "../src/lib/handedFiles";

// Drive adds only what is files: anything else a widget hands it is refused.
describe("files handed to Drive", () => {
    test("files and the folders they came in are taken", () => {
        const file = new File(["hi"], "Notes.txt");
        expect(isHandedFiles({ files: [{ file, path: "Trip/Notes.txt" }], folders: ["Trip"] })).toBe(true);
        expect(isHandedFiles({ files: [], folders: [] })).toBe(true);
    });

    test("anything else is not", () => {
        expect(isHandedFiles(null)).toBe(false);
        expect(isHandedFiles({ files: [{ file: "Notes.txt", path: "Notes.txt" }], folders: [] })).toBe(false);
        expect(isHandedFiles({ files: [], folders: [1] })).toBe(false);
        expect(isHandedFiles({ files: [] })).toBe(false);
    });
});
