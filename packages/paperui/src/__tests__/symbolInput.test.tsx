import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, test, vi } from "vitest";
import { PaperInput } from "../components/PaperInput";

test("a monogram pick commits the symbol once, and the field holds it after it redraws", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    try {
        const changes: string[] = [];
        let changed: HTMLInputElement | undefined;
        const [symbol, setSymbol] = createSignal("monogram:PB");
        render(() => <PaperInput type="symbol" label="Team" value={symbol()}
            onChange={(event) => {
                changed = event.currentTarget;
                changes.push(event.currentTarget.value);
                setSymbol(event.currentTarget.value);
            }} />);
        const field = screen.getByLabelText("Team") as HTMLInputElement;
        // the field holds the symbol; its name is drawn over it and describes it
        expect(field.value).toBe("monogram:PB");
        expect(field.getAttribute("aria-describedby")).toBeTruthy();
        expect(document.getElementById(field.getAttribute("aria-describedby")!)?.textContent).toBe("Monogram");
        fireEvent.keyDown(field, { key: "Enter" });
        const letters = screen.getByLabelText("Letters") as HTMLInputElement;
        expect(letters.value).toBe("PB");

        // letters a monogram can't hold never commit
        fireEvent.input(letters, { target: { value: "ab!" } });
        fireEvent.keyDown(letters, { key: "Enter" });
        expect(changes).toEqual([]);

        fireEvent.input(letters, { target: { value: " Q7 " } });
        fireEvent.keyDown(letters, { key: "Enter" });
        expect(changes).toEqual(["monogram:Q7"]);
        expect(screen.queryByLabelText("Letters")).toBeNull();
        // read again once the field has redrawn, the value is still the symbol
        expect(changed).toBe(field);
        expect(changed!.value).toBe("monogram:Q7");
        expect(symbol()).toBe("monogram:Q7");
    } finally {
        vi.unstubAllGlobals();
    }
});
