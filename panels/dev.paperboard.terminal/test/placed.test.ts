import { describe, expect, test } from "bun:test";
import { changedOrders, placeOf, placeTabs, sessionKey } from "../src/lib/placed";

// every computer's first tab has the same id
const desktop = placeTabs("c-desktop", [{ id: "tab1", label: "Tab 1" }, { id: "tab2", label: "Tab 2" }]);
const workshop = placeTabs("c-workshop", [
    { id: "tab1", label: "Tab 1", split: { direction: "right", session: { id: "pane1" } } },
    { id: "tab2", label: "Tab 2" },
]);
const all = [...desktop, ...workshop];

describe("tabs of several computers", () => {
    test("a key says its computer and its session there", () => {
        expect(placeOf(sessionKey("c-desktop", "a/b"))).toEqual({ computer: "c-desktop", session: "a/b" });
    });

    test("the same id on two computers is two tabs, and a split's shell is on its tab's computer", () => {
        expect(new Set(all.map((tab) => tab.id)).size).toBe(4);
        expect(placeOf(workshop[0].split!.session.id)).toEqual({ computer: "c-workshop", session: "pane1" });
    });

    test("a moved tab is saved on its own computer only", () => {
        const [d1, d2, w1, w2] = all.map((tab) => tab.id);
        expect(changedOrders(all, [d1, d2, w2, w1, workshop[0].split!.session.id])).toEqual([{ computer: "c-workshop", tabs: [workshop[1], workshop[0]] }]);
        // dragged among another computer's tabs, it stays in its own order
        expect(changedOrders(all, [d1, w1, d2, w2])).toEqual([]);
        expect(changedOrders(all, [d2, w1, w2, d1])).toEqual([{ computer: "c-desktop", tabs: [desktop[1], desktop[0]] }]);
    });

    test("a list that misses a tab saves nothing", () => {
        expect(changedOrders(all, [workshop[1].id])).toEqual([]);
    });
});
