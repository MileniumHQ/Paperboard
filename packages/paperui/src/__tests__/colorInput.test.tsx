import { fireEvent, render, screen } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { PaperInput } from "../components/PaperInput";
import { parseHex, toHex } from "../components/PaperInput/color";

const hex = (...channels: number[]) => "#" + channels.map((byte) => byte.toString(16).padStart(2, "0")).join("");

test("hex edits preserve RGB and opacity, including transparent colors", () => {
    for (const channels of [
        [0, 0, 0, 0], [18, 52, 86, 0], [255, 255, 255, 255],
        [0, 204, 102, 170], [255, 0, 128, 127], [157, 157, 157, 128],
    ]) {
        const value = hex(...channels);
        expect(toHex(parseHex(value, true)!, true)).toBe(value);
        expect(parseHex(value, false)).toBeUndefined();
    }
    expect(toHex(parseHex("AABBCC", true)!, true)).toBe(hex(170, 187, 204, 255));
    expect(parseHex("12345g", true)).toBeUndefined();
});

test("color edits commit through the named field, and Escape restores focus", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    try {
        const preset = hex(0, 153, 0);
        const changes: string[] = [];
        render(() => <PaperInput type="color" name="accent" label="Accent" defaultValue={hex(255, 0, 0)}
            presets={[preset]} onChange={(event) => changes.push(event.currentTarget.value)} />);
        const field = screen.getByLabelText("Accent") as HTMLInputElement;
        fireEvent.keyDown(field, { key: "Enter" });
        expect(screen.getAllByRole("slider")).toHaveLength(2);
        fireEvent.click(screen.getByRole("button", { name: preset }));
        expect(field.value).toBe(preset);
        fireEvent.keyDown(screen.getAllByRole("slider")[0]!, { key: "ArrowDown" });
        expect(changes).toEqual([preset, hex(0, 150, 0)]);
        fireEvent.keyDown(window, { key: "Escape" });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(document.activeElement).toBe(field);
    } finally {
        vi.unstubAllGlobals();
    }
});
