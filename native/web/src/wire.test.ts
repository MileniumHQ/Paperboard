import { expect, test } from "bun:test";
import { changed } from "./tree";
import { bytesOf, jsonOf, pack, packStream, streamOf, Unpacker, VIEW } from "./wire";

test("frames come out whole however their bytes are cut", () => {
    const view = 3 * 2 ** 32 + 7;
    const sent = [pack(VIEW, view, bytesOf('{"is":"copy","text":"né"}')), packStream(view, 9, new Uint8Array(300).fill(5))];
    const all = new Uint8Array(sent[0].length + sent[1].length);
    all.set(sent[0]);
    all.set(sent[1], sent[0].length);
    for (const size of [1, 3, 50, all.length]) {
        const unpacker = new Unpacker();
        const got = [];
        for (let at = 0; at < all.length; at += size) got.push(...unpacker.take(all.slice(at, at + size)));
        expect(got.map((frame) => frame.view)).toEqual([view, view]);
        expect(jsonOf(got[0])).toEqual({ is: "copy", text: "né" });
        expect(streamOf(got[1])).toEqual([9, new Uint8Array(300).fill(5)]);
    }
});

test("the end of a connection isn't a frame", () => {
    expect([...new Unpacker().take(new Uint8Array([...pack(VIEW, 1, new Uint8Array(0)), 0, 0, 0, 0]))]).toHaveLength(1);
});

test("an impossible size is refused", () => {
    expect(() => [...new Unpacker().take(new Uint8Array([255, 255, 255, 255]))]).toThrow();
});

test("only the part that's different is another one", () => {
    const shown = { PaperFlex: { "a/b": 1, children: [{ PaperInput: { value: null } }, { Text: "Say" }] } };
    const next = changed(shown, "/PaperFlex/children/0/PaperInput/value", "h");
    expect(next).toEqual({ PaperFlex: { "a/b": 1, children: [{ PaperInput: { value: "h" } }, { Text: "Say" }] } });
    expect(next.PaperFlex.children[1]).toBe(shown.PaperFlex.children[1]);
    expect(changed(shown, "/PaperFlex/a~1b", 2).PaperFlex["a/b"]).toBe(2);
    expect(() => changed(shown, "/PaperFlex/children/2/Text", "x")).toThrow();
});
