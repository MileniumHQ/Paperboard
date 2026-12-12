import { afterEach, describe, expect, test } from "bun:test";
import { capitalize, createStrings, languageFor, setLanguage } from "../src/strings";
import { parseJsonc } from "../src/vite";

const t = createStrings({
    en: {
        preview: { close: "Close", open: "Open" },
        table: { showing: "Showing {shown} of {total} rows" },
        files: { one: "{count} file", other: "{count} files" },
        help: "Read {link} first",
    },
    "fr-CA": {
        preview: { close: "Fermer" },
        files: { one: "{count} fichier", many: "{count} de fichiers", other: "{count} fichiers" },
    },
});

afterEach(() => setLanguage("en"));

describe("strings", () => {
    test("a library's own copy of this module shows the language the host set", async () => {
        // PaperUI bundles its own copy; a second instance of the file stands in for it
        const copy = (await import("../src/strings.ts?bundled-copy" as string)) as typeof import("../src/strings");
        const theirs = copy.createStrings({ en: { close: "Close" }, "fr-CA": { close: "Fermer" } });
        setLanguage("fr-CA");
        expect(copy.currentLanguage()).toBe("fr-CA");
        expect(theirs("close")).toBe("Fermer");
    });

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
        expect(() => t("preview.print")).toThrow('No string "preview.print"');
        expect(() => t("table.showing", { shown: 1 })).toThrow("{total}");
        expect(() => t("preview")).toThrow("group of strings");
    });

    test("shows the chosen language, and English for what it doesn't have", () => {
        setLanguage("fr-CA");
        expect(t("preview.close")).toBe("Fermer");
        expect(t("preview.open")).toBe("Open");
    });

    test("picks plural forms by the language, and writes numbers the shown language's way", () => {
        setLanguage("fr-CA");
        expect(t("files", { count: 1 })).toBe("1 fichier");
        expect(t("files", { count: 0 })).toBe("0 fichier");
        expect(t("files", { count: 2 })).toBe("2 fichiers");
        expect(t("files", { count: 1_000_000 })).toBe(`${new Intl.NumberFormat("fr-CA").format(1_000_000)} de fichiers`);
        // an English string, its numbers in French
        expect(t("table.showing", { shown: 3, total: 1200 })).toBe(`Showing 3 of ${new Intl.NumberFormat("fr-CA").format(1200)} rows`);
    });

    test("finds the closest language Paperboard has", () => {
        expect(languageFor(["es-MX", "en-US"])).toBe("es-419");
        expect(languageFor(["fr_FR"])).toBe("fr-CA");
        expect(languageFor(["de-DE", "fr-CA"])).toBe("fr-CA");
        expect(languageFor(["de-DE"])).toBe("en");
    });

    test("capitalizes the language's way", () => {
        expect(capitalize("écran")).toBe("Écran");
        expect(capitalize("")).toBe("");
    });

    test("refuses a language Paperboard isn't written in", () => {
        expect(() => setLanguage("de" as never)).toThrow("isn't written in");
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
