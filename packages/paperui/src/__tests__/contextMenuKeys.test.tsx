import { expect, test } from "vitest";
import { createSignal } from "solid-js";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { PaperContextMenu, PaperContextMenuItem } from "../index";

test.each([false, true])("Tab closes an open menu (Shift: %s), with focus back on what it was opened from for the browser to move on", (shiftKey) => {
    const [open, setOpen] = createSignal(false);
    render(() => (
        <>
            <button type="button">Tile</button>
            <PaperContextMenu open={open()} x={0} y={0} onClose={() => setOpen(false)}>
                <PaperContextMenuItem>Restart</PaperContextMenuItem>
            </PaperContextMenu>
        </>
    ));
    const tile = screen.getByRole("button", { name: "Tile" });
    tile.focus();
    setOpen(true);
    screen.getByRole("menu").focus();

    // true: the key's own move was left to the browser
    expect(fireEvent.keyDown(screen.getByRole("menu"), { key: "Tab", shiftKey })).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(tile);
});
