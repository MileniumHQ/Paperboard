import { expect, test } from "vitest";
import { createSignal } from "solid-js";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { PaperContextMenu, PaperContextMenuItem, PaperModal } from "../index";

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

test.each(["Tab", "Escape"])("%s in a menu opened from a dialog closes the menu and not the dialog", (key) => {
    const [open, setOpen] = createSignal(false);
    const [dialog, setDialog] = createSignal(true);
    render(() => (
        <PaperModal open={dialog()} title="Rename" onClose={() => setDialog(false)}>
            <button type="button">More</button>
            <PaperContextMenu open={open()} x={0} y={0} onClose={() => setOpen(false)}>
                <PaperContextMenuItem>Restart</PaperContextMenuItem>
            </PaperContextMenu>
        </PaperModal>
    ));
    const more = screen.getByRole("button", { name: "More" });
    more.focus();
    setOpen(true);
    screen.getByRole("menu").focus();
    fireEvent.keyDown(screen.getByRole("menu"), { key });
    expect([open(), dialog()]).toEqual([false, true]);
    expect(document.activeElement).toBe(more);
});

test("Escape that closes a menu reaches the page marked as handled, so page shortcuts leave it alone", () => {
    const [open, setOpen] = createSignal(true);
    render(() => (
        <PaperContextMenu open={open()} x={0} y={0} onClose={() => setOpen(false)}>
            <PaperContextMenuItem>Restart</PaperContextMenuItem>
        </PaperContextMenu>
    ));
    let handled: boolean | undefined;
    const seen = (e: KeyboardEvent) => (handled = e.defaultPrevented);
    window.addEventListener("keydown", seen);
    screen.getByRole("menu").focus();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    window.removeEventListener("keydown", seen);
    expect(open()).toBe(false);
    expect(handled).toBe(true);
});
