import { describe, expect, test } from "vitest";
import { LANGUAGES, type Language } from "@mileniumhq/paperapi/strings";
import { formatSymbol, isEmoji, isIconName, loadEmoji, loadMaterialIcons, parseSymbol } from "../symbols";

// What a picker offers must be what a symbol can hold: a regenerated list
// that offers something the symbol refuses would break at the click.
describe("the symbol picker's lists", () => {
    test("every icon is a symbol, once", async () => {
        const icons = await loadMaterialIcons();
        expect(icons.length).toBeGreaterThan(3000);
        expect(new Set(icons.map((icon) => icon.name)).size).toBe(icons.length);
        for (const icon of icons) {
            expect(isIconName(icon.name), icon.name).toBe(true);
            expect(icon.categories.length, icon.name).toBeGreaterThan(0);
        }
        expect(icons.find((icon) => icon.name === "laptop_mac")?.categories).toContain("hardware");
    });

    test("every emoji is a symbol, with the same emoji named in every language", async () => {
        const english = await loadEmoji("en");
        const shown = english.flatMap((group) => group.emoji.map((entry) => entry.emoji));
        expect(english.map((group) => group.id)).toEqual(["smileys-emotion", "people-body", "animals-nature", "food-drink", "travel-places", "activities", "objects", "symbols", "flags"]);
        expect(new Set(shown).size).toBe(shown.length);
        for (const group of english) {
            for (const entry of group.emoji) {
                expect(parseSymbol(formatSymbol({ kind: "emoji", emoji: entry.emoji }))).toEqual({ kind: "emoji", emoji: entry.emoji });
                expect(entry.label, entry.emoji).not.toBe("");
                if (entry.tones) {
                    expect(entry.tones, entry.emoji).toHaveLength(5);
                    for (const tone of entry.tones) expect(isEmoji(tone), tone).toBe(true);
                }
            }
        }
        for (const language of Object.keys(LANGUAGES) as Language[]) {
            const groups = await loadEmoji(language);
            expect(groups.flatMap((group) => group.emoji.map((entry) => entry.emoji)), language).toEqual(shown);
        }
        expect((await loadEmoji("fr-CA"))[0]!.emoji[0]!.label).toBe("visage rieur");
    });
});
