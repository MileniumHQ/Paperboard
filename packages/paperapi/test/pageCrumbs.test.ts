import { expect, test } from "bun:test";
import { pageCrumbsMessage, panelPlaces } from "../src/pageCrumbs";
import type { FrameSession } from "../src/frameSession";

const session = { generation: "g" } as FrameSession;

test("a panel's places are sent with the ones Back leaves, and titles alone for an app from before places", () => {
    const places = [
        { title: "My Server", back: true },
        { title: " Files ", back: false },
        { title: "", back: true },
    ];
    expect(pageCrumbsMessage({ places, back: true }, session)).toEqual({
        type: "paperboard:page-crumbs",
        generation: "g",
        places: [{ title: "My Server", back: true }, { title: "Files", back: false }],
        back: true,
        titles: ["My Server"],
    });
    expect(pageCrumbsMessage({ places }, null)).toBeNull();
    expect(pageCrumbsMessage({ places }, { ...session, widget: "w" } as unknown as FrameSession)).toBeNull();
});

test("the app reads a panel's places, and the titles of one built before them", () => {
    expect(panelPlaces({ places: [{ title: "A" }, { title: "B", back: true }, { title: 3 }, null], titles: ["old"], back: true })).toEqual({
        places: [{ title: "A", back: false }, { title: "B", back: true }],
        back: true,
        reachable: true,
    });
    // a dialog alone is something to close
    expect(panelPlaces({ places: [], back: true })).toMatchObject({ places: [], back: true });
    // it doesn't know the message that goes to a place
    expect(panelPlaces({ titles: ["A", 3] })).toEqual({ places: [{ title: "A", back: true }], back: true, reachable: false });
    expect(panelPlaces({})).toBeNull();
});

test("a frame can't fill the app's bar: many or long places are cut", () => {
    const read = panelPlaces({ places: Array.from({ length: 500 }, () => ({ title: "x".repeat(5000), back: true })) })!.places;
    expect(read.length).toBe(64);
    expect(read[0]!.title.length).toBe(80);
});
