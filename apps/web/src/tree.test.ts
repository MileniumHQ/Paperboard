import { expect, test } from "bun:test";
import { tidy } from "./tree";

test("a panel can leave out any prop, also of what's in one", () => {
    const row = { PaperListItem: { value: "a", title: "One", actions: [{ PaperButton: { children: [{ Text: "Go" }] } }] } };
    const page = tidy({ PaperPlaces: { places: [{ title: "Here" }], children: [{ PaperList: { children: [row] } }, { PaperStatTile: { meter: { value: 5 } } }] } });
    expect(page.places).toEqual([{ title: "Here", onBack: null }]);
    const [list, tile] = page.children;
    expect([list.variant, list.direction, list.onReorder]).toEqual(["separated", "vertical", null]);
    expect(list.children[0].actions[0]).toMatchObject({ variant: "primary", size: "medium", title: "", onClick: null, picks: null });
    expect(tile.meter).toEqual({ value: 5, variant: null });
    // One's list isn't another's
    expect(tidy({ PaperList: {} }).children).not.toBe(tidy({ PaperList: {} }).children);
});
