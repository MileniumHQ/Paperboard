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
        const { container } = render(() => <PaperInput type="symbol" name="team" label="Team" value={symbol()}
            onChange={(event) => {
                changed = event.currentTarget;
                changes.push(event.currentTarget.value);
                setSymbol(event.currentTarget.value);
            }} />);
        const trigger = screen.getByRole("combobox", { name: "Team" });
        const field = container.querySelector<HTMLInputElement>('input[type="hidden"][name="team"]')!;
        expect(field.value).toBe("monogram:PB");
        expect(trigger.textContent).toContain("Monogram");
        expect(trigger.textContent).not.toContain("monogram:");
        fireEvent.keyDown(trigger, { key: "Enter" });
        expect(document.getElementById(trigger.getAttribute("aria-controls")!)?.getAttribute("role")).toBe("dialog");
        const letters = screen.getByLabelText("Letters") as HTMLInputElement;
        expect(letters.value).toBe("PB");

        // letters a monogram can't hold never commit
        fireEvent.input(letters, { target: { value: "ab!" } });
        fireEvent.keyDown(letters, { key: "Enter" });
        expect(changes).toEqual([]);

        fireEvent.input(letters, { target: { value: " Q7 " } });
        fireEvent.keyDown(letters, { key: "Enter", isComposing: true });
        fireEvent.keyDown(letters, { key: "Enter", keyCode: 229 });
        expect(changes).toEqual([]);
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

function measureGrid() {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    // jsdom has no layout. Give the grid a viewport and a measured cell.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(320);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(24);
}

test("the listbox keeps keyboard focus and commits only a current search result", async () => {
    measureGrid();
    try {
        const [symbol, setSymbol] = createSignal("dns");
        const changes: string[] = [];
        render(() => <PaperInput type="symbol" label="Icon" value={symbol()}
            onChange={(event) => changes.push(event.currentTarget.value)} />);
        fireEvent.keyDown(screen.getByRole("combobox", { name: "Icon" }), { key: "Enter" });
        const grid = await screen.findByRole("listbox");
        const search = screen.getByRole("searchbox");
        const active = () => document.getElementById(grid.getAttribute("aria-activedescendant")!)!;
        setSymbol("star");
        expect(active().getAttribute("aria-label")).toBe("Star");
        expect(active().getAttribute("aria-selected")).toBe("true");
        setSymbol("dns");
        fireEvent.input(search, { target: { value: "star" } });
        search.focus();
        fireEvent.keyDown(search, { key: "ArrowDown", isComposing: true });
        fireEvent.keyDown(search, { key: "Enter", keyCode: 229 });
        expect(document.activeElement).toBe(search);
        fireEvent.keyDown(search, { key: "ArrowDown" });
        expect(document.activeElement).toBe(grid);
        fireEvent.keyDown(grid, { key: "ArrowRight" });
        grid.scrollTop = 600;
        fireEvent.scroll(grid);
        expect(document.activeElement).toBe(grid);
        expect(grid.hasAttribute("aria-activedescendant")).toBe(false);
        fireEvent.keyDown(grid, { key: "ArrowLeft" });
        expect(active().getAttribute("aria-label")).toBe("Star");
        expect(grid.scrollTop).toBe(0);
        fireEvent.keyDown(grid, { key: "End", metaKey: true });
        expect(active().getAttribute("aria-posinset")).toBe(active().getAttribute("aria-setsize"));
        fireEvent.keyDown(grid, { key: "Home", metaKey: true });
        expect(active().getAttribute("aria-posinset")).toBe("1");
        fireEvent.keyDown(grid, { key: "ArrowUp" });
        fireEvent.input(search, { target: { value: "zzzzzzzz" } });
        expect(screen.queryByRole("listbox")).toBeNull();
        fireEvent.keyDown(search, { key: "Enter" });
        expect(changes).toEqual([]);
        fireEvent.input(search, { target: { value: "home" } });
        fireEvent.keyDown(search, { key: "Enter" });
        expect(changes).toEqual(["home"]);
    } finally {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});

test("the selected emoji's group stays current even when its heading cannot reach the top", async () => {
    measureGrid();
    try {
        render(() => <PaperInput type="symbol" label="Badge" value="emoji:🏁" />);
        fireEvent.keyDown(screen.getByRole("combobox", { name: "Badge" }), { key: "Enter" });
        const grid = await screen.findByRole("listbox");
        const flag = document.getElementById(grid.getAttribute("aria-activedescendant")!)!;
        expect(flag.closest('[role="group"]')?.getAttribute("aria-label")).toBe("Flags");
        expect(screen.getByRole("button", { name: "Flags" }).getAttribute("aria-current")).toBe("true");
        grid.scrollTop = 0;
        fireEvent.scroll(grid);
        expect(screen.getByRole("button", { name: "Flags" }).hasAttribute("aria-current")).toBe(false);
    } finally {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});
