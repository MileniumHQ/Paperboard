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
        fireEvent.click(screen.getByText("Media"));
        expect(screen.queryByText("Music")).toBeNull();
    });
});
