import { fireEvent, render, screen } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { PaperInput } from "../components/PaperInput";
import { parseHex, toHex } from "../components/PaperInput/color";

test("hex edits preserve RGB and opacity, including transparent colors", () => {
    for (const value of ["#00000000", "#12345600", "#ffffffff", "#00cc66aa", "#ff00807f", "#9d9d9d80"]) {
        expect(toHex(parseHex(value, true)!, true)).toBe(value);
        expect(parseHex(value, false)).toBeUndefined();
    }
    expect(toHex(parseHex("AABBCC", true)!, true)).toBe("#aabbccff");
    expect(parseHex("#12345g", true)).toBeUndefined();
});

test("color edits commit through the named field, and Escape restores focus", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    try {
        const changes: string[] = [];
        render(() => <PaperInput type="color" name="accent" label="Accent" defaultValue="#ff0000"
            presets={["#009900"]} onChange={(event) => changes.push(event.currentTarget.value)} />);
        const field = screen.getByLabelText("Accent") as HTMLInputElement;
        fireEvent.keyDown(field, { key: "Enter" });
        expect(screen.getAllByRole("slider")).toHaveLength(2);
        fireEvent.click(screen.getByRole("button", { name: "#009900" }));
        expect(field.value).toBe("#009900");
        fireEvent.keyDown(screen.getAllByRole("slider")[0]!, { key: "ArrowDown" });
        expect(changes).toEqual(["#009900", "#009600"]);
        fireEvent.keyDown(window, { key: "Escape" });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(document.activeElement).toBe(field);
    } finally {
        vi.unstubAllGlobals();
    }
});
