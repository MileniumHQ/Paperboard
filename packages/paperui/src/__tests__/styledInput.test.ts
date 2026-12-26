import { describe, expect, test } from "vitest";
import { ansiStyle, readAnsi, writeAnsi } from "../index";
import { fromCells, lookOf, replaceCells, toCells } from "../components/PaperStyledInput/cells";

const hex = (...channels: number[]) => "#" + channels.map((byte) => byte.toString(16).padStart(2, "0")).join("");

describe("ANSI text", () => {
    test("looks are read and written, and whatever else a terminal is told is left out", () => {
        const said = "\x1b[32m[12:00 INFO]: \x1b[1;38;2;255;170;0mHi\x1b[22m\x1b[2K there\x1b[m\x1b]0;title\x07!\x1b]8;;https://a\x1b\\";
        const runs = readAnsi(said);
        expect(runs).toEqual([
            { text: "[12:00 INFO]: ", look: { color: 2 } },
            { text: "Hi", look: { bold: true, color: hex(255, 170, 0) } },
            { text: " there", look: { color: hex(255, 170, 0) } },
            { text: "!", look: {} },
        ]);
        expect(readAnsi(writeAnsi(runs))).toEqual(runs);
        expect(readAnsi("\x1b[38;5;208;104mx\x1b[")).toEqual([{ text: "x", look: { color: hex(255, 135, 0), background: 12 } }]);
        const [gold, light, dark] = [hex(255, 170, 0), hex(160, 95, 0), hex(255, 180, 60)];
        expect(ansiStyle(runs[2]!.look, [{ color: gold, light, dark }])).toEqual({ color: `light-dark(${light}, ${dark})` });
        expect(ansiStyle(runs[2]!.look)).toEqual({ color: gold });
    });

    test("an edit keeps to the lines and the length, and to the looks around it", () => {
        const cells = toCells("\x1b[1mab\x1b[0m\ncd");
        const { cells: after, caret } = replaceCells(cells, 5, 5, toCells("e\nfgh"), { lines: 2, maxLength: 7 });
        expect([after.map((cell) => cell.text).join(""), caret]).toEqual(["ab\ncde f", 8]);
        expect(lookOf(cells, 2)).toEqual({ bold: true });
        expect(lookOf(cells, 0, 5).bold).toBeUndefined();
    });
});
