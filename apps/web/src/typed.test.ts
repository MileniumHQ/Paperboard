import { expect, test } from "bun:test";
import { bytesOfKey, typedWith } from "./typed";

test("keys that a phone's keyboard lacks send what a terminal's do", () => {
    expect(bytesOfKey("up", false)).toBe("\x1b[A");
    expect(bytesOfKey("up", true)).toBe("\x1bOA");
    expect(bytesOfKey("left", true, { ctrl: true, alt: false })).toBe("\x1b[1;5D");
    expect(bytesOfKey("pageUp", false, { ctrl: false, alt: true })).toBe("\x1b[5;3~");
    expect(typedWith("c", { ctrl: true, alt: false })).toBe("\x03");
    expect(typedWith("[", { ctrl: true, alt: true })).toBe("\x1b\x1b");
    expect(typedWith("1", { ctrl: true, alt: false })).toBe("1");
    expect(typedWith("pasted", { ctrl: true, alt: false })).toBeUndefined();
    expect(typedWith("c", { ctrl: false, alt: false })).toBeUndefined();
});
