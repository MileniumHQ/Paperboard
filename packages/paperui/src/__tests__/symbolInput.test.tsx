import { fireEvent, render, screen } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { PaperInput } from "../components/PaperInput";

test("a monogram pick commits the symbol once, and the field shows its kind", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    try {
        const changes: string[] = [];
        render(() => <PaperInput type="symbol" label="Team" defaultValue="monogram:PB"
            onChange={(event) => changes.push(event.currentTarget.value)} />);
        const field = screen.getByLabelText("Team") as HTMLInputElement;
        expect(field.value).toBe("Monogram");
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
        expect(field.value).toBe("Monogram");
        expect(screen.queryByLabelText("Letters")).toBeNull();
    } finally {
        vi.unstubAllGlobals();
    }
});
