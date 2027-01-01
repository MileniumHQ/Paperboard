import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { PaperList, PaperListAction, PaperListItem, PaperListSection } from "../index";

describe("PaperList items", () => {
    test("a right-click on an item, a link item included, reaches its onContextMenu", () => {
        const onItem = vi.fn((e: MouseEvent) => e.preventDefault());
        const onLink = vi.fn();
        render(() => (
            <PaperList variant="menu" name="menu" value="a">
                <PaperListItem value="a" onContextMenu={onItem}>
                    Photos
                </PaperListItem>
                <PaperListItem value="b" href="#b" onContextMenu={onLink}>
                    Docs
                </PaperListItem>
            </PaperList>
        ));
        const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
        screen.getByText("Photos").dispatchEvent(event);
        expect(onItem).toHaveBeenCalledTimes(1);
        expect(event.defaultPrevented).toBe(true);
        fireEvent.contextMenu(screen.getByText("Docs"));
        expect(onLink).toHaveBeenCalledTimes(1);
    });

    test("a link item marks the list's value as the current page", () => {
        render(() => (
            <PaperList variant="menu" name="menu" value="b">
                <PaperListItem value="a" href="#a">Photos</PaperListItem>
                <PaperListItem value="b" href="#b">Docs</PaperListItem>
            </PaperList>
        ));
        expect(screen.getByText("Docs").closest("a")!.getAttribute("aria-current")).toBe("page");
        expect(screen.getByText("Photos").closest("a")!.hasAttribute("aria-current")).toBe(false);
    });

    test("an item's onClick runs once per click, and once per key press on its radio", () => {
        const onClick = vi.fn();
        render(() => (
            <PaperList variant="menu" name="menu" value="a">
                <PaperListItem value="a">Photos</PaperListItem>
                <PaperListItem value="b" onClick={onClick}>
                    Docs
                </PaperListItem>
            </PaperList>
        ));
        // the browser sends a click on the label on to the radio inside it
        fireEvent.click(screen.getByText("Docs"));
        expect(onClick).toHaveBeenCalledTimes(1);
        // a key press clicks the radio alone
        fireEvent.click(screen.getByText("Docs").closest("label")!.querySelector("input")!);
        expect(onClick).toHaveBeenCalledTimes(2);
    });

    test("an action runs on a click and is never the list's value", () => {
        const onValueChange = vi.fn();
        const onClick = vi.fn();
        render(() => (
            <PaperList variant="menu" name="menu" value="a" onValueChange={onValueChange}>
                <PaperListItem value="a">Photos</PaperListItem>
                <PaperListAction icon="add" onClick={onClick}>
                    Link a folder
                </PaperListAction>
            </PaperList>
        ));
        fireEvent.click(screen.getByRole("button", { name: /Link a folder/ }));
        expect(onClick).toHaveBeenCalledTimes(1);
        expect(onValueChange).not.toHaveBeenCalled();
    });

    test("disabled items and actions can't be pressed", () => {
        const onValueChange = vi.fn();
        const onClick = vi.fn();
        render(() => (
            <PaperList variant="menu" name="menu" value="a" onValueChange={onValueChange}>
                <PaperListItem value="a">Photos</PaperListItem>
                <PaperListItem value="b" disabled>
                    Docs
                </PaperListItem>
                <PaperListAction disabled onClick={onClick}>
                    Link a folder
                </PaperListAction>
            </PaperList>
        ));
        fireEvent.click(screen.getByText("Docs"));
        fireEvent.click(screen.getByRole("button", { name: /Link a folder/ }));
        expect(onValueChange).not.toHaveBeenCalled();
        expect(onClick).not.toHaveBeenCalled();
    });

    test("a section folds its items away, and they stay choosable when open", () => {
        const onValueChange = vi.fn();
        render(() => (
            <PaperList variant="menu" name="menu" value="a" onValueChange={onValueChange}>
                <PaperListSection title="Media">
                    <PaperListItem value="a">Photos</PaperListItem>
                    <PaperListItem value="b">Music</PaperListItem>
                </PaperListSection>
            </PaperList>
        ));
        fireEvent.click(screen.getByText("Music"));
        expect(onValueChange).toHaveBeenCalledWith("b");
        const header = screen.getByRole("button", { name: /Media/ });
        expect(header.getAttribute("aria-expanded")).toBe("true");
        fireEvent.click(header);
        expect(header.getAttribute("aria-expanded")).toBe("false");
        expect(screen.queryByText("Music")).toBeNull();
    });

    test("a fixed item isn't dragged, and isn't in the order", () => {
        const onReorder = vi.fn();
        render(() => (
            <PaperList variant="menu" name="menu" value="all" reorderable onReorder={onReorder}>
                <PaperListItem value="all" fixed>
                    All
                </PaperListItem>
                <PaperListItem value="a">Photos</PaperListItem>
                <PaperListItem value="b">Music</PaperListItem>
            </PaperList>
        ));
        const rows = ["All", "Photos", "Music"].map((name) => screen.getByText(name).closest("[data-value]")!);
        rows.forEach((row, place) => {
            row.getBoundingClientRect = () => new DOMRect(0, place * 40, 100, 40);
        });
        const drag = (row: Element, by: number) => {
            fireEvent.pointerDown(row, { button: 0, pointerId: 1, clientY: 0 });
            fireEvent.pointerMove(window, { pointerId: 1, clientY: by });
            fireEvent.pointerUp(window, { pointerId: 1, clientY: by });
        };
        drag(rows[0], 80);
        expect(onReorder).not.toHaveBeenCalled();
        drag(rows[1], 45);
        expect(onReorder).toHaveBeenCalledWith(["b", "a"]);
    });
});
