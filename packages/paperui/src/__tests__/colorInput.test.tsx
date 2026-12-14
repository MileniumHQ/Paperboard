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

test("color edits commit through the named hidden input, Escape restores focus, and outside click does not steal focus", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    try {
        const preset = hex(0, 153, 0);
        const changes: string[] = [];
        const { container } = render(() => (
            <>
                <PaperInput type="color" name="accent" label="Accent" defaultValue={hex(255, 0, 0)}
                    presets={[preset]} onChange={(event) => changes.push(event.currentTarget.value)} />
                <button type="button">Outside</button>
            </>
        ));
        const trigger = screen.getByRole("combobox", { name: "Accent" });
        const hidden = container.querySelector<HTMLInputElement>('input[type="hidden"][name="accent"]')!;
        expect(hidden.value).toBe(hex(255, 0, 0));
        expect(trigger.textContent).toBe(hex(255, 0, 0));
        expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
        expect(trigger.getAttribute("aria-expanded")).toBe("false");
        expect(trigger.getAttribute("aria-controls")).toBeNull();

        fireEvent.keyDown(trigger, { key: "Enter" });
        const dialog = screen.getByRole("dialog");
        expect(trigger.getAttribute("aria-expanded")).toBe("true");
        expect(trigger.getAttribute("aria-controls")).toBe(dialog.id);
        expect(screen.getAllByRole("slider")).toHaveLength(2);

        fireEvent.click(screen.getByRole("button", { name: preset }));
        expect(hidden.value).toBe(preset);
        expect(trigger.textContent).toBe(preset);
        fireEvent.keyDown(screen.getAllByRole("slider")[0]!, { key: "ArrowDown" });
        expect(changes).toEqual([preset, hex(0, 150, 0)]);

        fireEvent.keyDown(window, { key: "Escape" });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(trigger.getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement).toBe(trigger);

        // outside pointerdown closes without stealing focus back to the trigger
        fireEvent.click(trigger);
        expect(screen.getByRole("dialog")).toBeTruthy();
        const outside = screen.getByRole("button", { name: "Outside" });
        outside.focus();
        fireEvent.pointerDown(outside);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(document.activeElement).toBe(outside);
    } finally {
        vi.unstubAllGlobals();
    }
});
