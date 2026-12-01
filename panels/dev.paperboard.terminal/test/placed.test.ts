import { describe, expect, test } from "bun:test";
import { inOrder, keepPlaces, placeOf, placeTabs, sessionKey } from "../src/lib/placed";

describe("tabs of several computers", () => {
    test("a key says its computer and its session there", () => {
        expect(placeOf(sessionKey("c-desktop", "a/b"))).toEqual({ computer: "c-desktop", session: "a/b" });
    });

    test("the same id on two computers is two tabs, and a split's shell is on its tab's computer", () => {
        const tabs = [{ id: "tab1", label: "Tab 1", split: { direction: "right" as const, session: { id: "pane1" } } }];
        const [here, there] = [placeTabs("c-desktop", tabs)[0]!, placeTabs("c-workshop", tabs)[0]!];
        expect(here.id).not.toBe(there.id);
        expect(placeOf(there.split!.session.id)).toEqual({ computer: "c-workshop", session: "pane1" });
    });

    test("tabs mix in the order shared, and those it doesn't name come after, as they were made", () => {
        const [a1, b1, a2, b2] = ["a/tab1", "b/tab1", "a/tab_200_x", "b/tab_100_y"];
        expect(inOrder([a1, a2, b1, b2], [b1, a1])).toEqual([b1, a1, b2, a2]);
        expect(inOrder([a1, a2, b1, b2], [a2, b1, "gone/tab1", a1, b2])).toEqual([a2, b1, a1, b2]);
        expect(inOrder([a1, b1, a2], [])).toEqual([a1, b1, a2]);
    });

    test("tabs moved by hand leave those of a computer away where they were, and forget closed ones", () => {
        const away = (key: string) => key.startsWith("b/");
        expect(keepPlaces(["a/2", "a/1"], ["a/1", "b/1", "a/2", "b/2"], away)).toEqual(["a/2", "b/2", "a/1", "b/1"]);
        expect(keepPlaces(["a/2", "a/1"], ["b/1", "gone/1", "a/1", "a/2"], away)).toEqual(["b/1", "a/2", "a/1"]);
    });
});
