import { describe, expect, test } from "bun:test";
import { formatSymbol, isSymbol, parseSymbol } from "../src/symbol";

// A symbol is kept in settings and sent between computers: what one version
// wrote, every later one must read as the same symbol.
describe("symbols", () => {
    test("a bare name is an icon, so icon names kept before symbols still read", () => {
        expect(parseSymbol("laptop_mac")).toEqual({ kind: "icon", name: "laptop_mac" });
        expect(parseSymbol("10k")).toEqual({ kind: "icon", name: "10k" });
    });

    test("an icon cannot masquerade as another kind of symbol", () => {
        for (const name of ["emoji:🦊", "monogram:PB"]) {
            expect(() => formatSymbol({ kind: "icon", name })).toThrow("Not a symbol");
        }
    });

    test("an emoji is one character as people see it, joined sequences and skin tones included", () => {
        for (const emoji of ["🦊", "👋🏽", "🏳️‍🌈", "👩‍👩‍👧", "❤️", "1️⃣"]) {
            const value = formatSymbol({ kind: "emoji", emoji });
            expect(value).toBe(`emoji:${emoji}`);
            expect(parseSymbol(value)).toEqual({ kind: "emoji", emoji });
        }
    });

    test("a monogram is one to three letters or digits in any script", () => {
        for (const text of ["P", "PB", "pb2", "Éé", "漢字", "ДМ"]) {
            expect(parseSymbol(formatSymbol({ kind: "monogram", text }))).toEqual({ kind: "monogram", text });
        }
    });

    test("anything else is refused, not drawn as something it isn't", () => {
        for (const value of ["", "Laptop", "laptop mac", "laptop__mac", "_x", "emoji:", "emoji:🦊🦊", "emoji:a", "monogram:", "monogram:ABCD", "monogram:A B", "monogram:🦊", "monogram:a-b", "😀"]) {
            expect(isSymbol(value)).toBe(false);
            expect(() => parseSymbol(value)).toThrow("Not a symbol");
        }
        expect(isSymbol(undefined)).toBe(false);
        expect(isSymbol({ kind: "icon", name: "home" })).toBe(false);
        expect(() => formatSymbol({ kind: "monogram", text: "ABCD" })).toThrow("Not a symbol");
        expect(() => formatSymbol({ kind: "emoji", emoji: "x" })).toThrow("Not a symbol");
    });
});
