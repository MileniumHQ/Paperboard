import { describe, expect, test } from "bun:test";
import { createStrings } from "../src/strings";
import { parseJsonc } from "../src/vite";

const t = createStrings({
    preview: { close: "Close" },
    table: { showing: "Showing {shown} of {total} rows" },
    files: { one: "{count} file", other: "{count} files" },
    help: "Read {link} first",
});

describe("strings", () => {
    test("finds a string by its key", () => {
        expect(t("preview.close")).toBe("Close");
    });

    test("fills gaps, writing numbers the language's way", () => {
        expect(t("table.showing", { shown: 3, total: 1200 })).toBe("Showing 3 of 1,200 rows");
    });

    test("picks the plural form for the count", () => {
        expect(t("files", { count: 1 })).toBe("1 file");
        expect(t("files", { count: 0 })).toBe("0 files");
    });

    test("cuts a string at its gaps for JSX", () => {
        const link = { tag: "a" };
        expect(t.parts("help", { link })).toEqual(["Read ", link, " first"]);
    });

    test("throws for a missing key, a missing value, or a group without a count", () => {
        expect(() => t("preview.open")).toThrow('No string "preview.open"');
        expect(() => t("table.showing", { shown: 1 })).toThrow("{total}");
        expect(() => t("preview")).toThrow("group of strings");
    });

    test("reads comments and trailing commas, leaving strings alone", () => {
        const text = `{
            // a comment
            "a": "x // not a comment, }", /* another */
            "b": ["y",],
        }`;
        expect(parseJsonc(text)).toEqual({ a: "x // not a comment, }", b: ["y"] });
    });
});
