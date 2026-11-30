import { expect, test } from "bun:test";
import { pageCrumbsMessage, pagePlaces } from "../src/pageCrumbs";
import type { FrameSession } from "../src/frameSession";

const session = { generation: "g" } as FrameSession;

test("a panel's places are sent with the ones Back leaves, and titles alone for an app from before places", () => {
    const places = [
        { title: "My Server", back: true },
        { title: " Files ", back: false },
        { title: "", back: true },
    ];
    expect(pageCrumbsMessage({ places }, session)).toEqual({
        type: "paperboard:page-crumbs",
        generation: "g",
        places: [{ title: "My Server", back: true }, { title: "Files", back: false }],
        titles: ["My Server"],
    });
    expect(pageCrumbsMessage({ places }, null)).toBeNull();
    expect(pageCrumbsMessage({ places }, { ...session, widget: "w" } as unknown as FrameSession)).toBeNull();
});

test("the app reads a panel's places, and the titles of one built before them", () => {
    expect(pagePlaces({ places: [{ title: "A" }, { title: "B", back: true }, { title: 3 }, null], titles: ["old"] })).toEqual([
        { title: "A", back: false },
        { title: "B", back: true },
    ]);
    expect(pagePlaces({ titles: ["A", 3] })).toEqual([{ title: "A", back: true }]);
    expect(pagePlaces({})).toBeNull();
});

test("a frame can't fill the app's bar: many or long places are cut", () => {
    const read = pagePlaces({ places: Array.from({ length: 500 }, () => ({ title: "x".repeat(5000), back: true })) })!;
    expect(read.length).toBe(64);
    expect(read[0]!.title.length).toBe(80);
});
