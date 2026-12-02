import { expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { PaperList, PaperListItem } from "../index";

test("a list of buttons: the arrows move focus without choosing, and every press chooses", () => {
    const onValueChange = vi.fn();
    const onClick = vi.fn();
    render(() => (
        <PaperList name="folders" buttons value="a" onValueChange={onValueChange}>
            <PaperListItem value="a">Photos</PaperListItem>
            <PaperListItem value="b" disabled>
                Docs
            </PaperListItem>
            <PaperListItem value="c" onClick={onClick}>
                Music
            </PaperListItem>
        </PaperList>
    ));
    const button = (name: string) => screen.getByRole("button", { name });
    button("Photos").focus();
    fireEvent.keyDown(button("Photos"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(button("Music"));
    fireEvent.keyDown(button("Music"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(button("Photos"));
    fireEvent.keyDown(button("Photos"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(button("Music"));
    expect(onValueChange).not.toHaveBeenCalled();

    // the chosen item, a disabled one, and a press on the row rather than the button
    fireEvent.click(button("Photos"));
    fireEvent.click(screen.getByText("Docs"));
    fireEvent.click(screen.getByText("Music"));
    expect(onValueChange.mock.calls).toEqual([["a"], ["c"]]);
    expect(onClick).toHaveBeenCalled();
});
