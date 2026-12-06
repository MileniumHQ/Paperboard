import { describe, expect, test } from "bun:test";
import type { Place } from "../src/lib/contract";
import { diskSpace, fullness, whenLabel } from "../src/lib/widgetFigures";

const GB = 1024 ** 3;
const place = (over: Partial<Place> & Pick<Place, "id" | "kind" | "name">): Place => ({ location: `/${over.id}`, available: true, ...over });

describe("the Storage widget's disks", () => {
    test("a folder linked from Drive's own disk doesn't count that disk twice, and Drive's own names it", () => {
        const disks = diskSpace([
            place({ id: "f1", kind: "folder", name: "Pictures", free: 50 * GB, total: 500 * GB, volume: "root" }),
            place({ id: "drive", kind: "own", name: "Drive", free: 50 * GB, total: 500 * GB, volume: "root" }),
            place({ id: "d1", kind: "disk", name: "Samsung T7", free: 900 * GB, total: 1000 * GB, volume: "t7" }),
            place({ id: "f2", kind: "folder", name: "Films", free: 900 * GB, total: 1000 * GB, volume: "t7" }),
        ]);
        expect(disks).toEqual([
            { id: "drive", name: "Drive", free: 50 * GB, total: 500 * GB },
            { id: "d1", name: "Samsung T7", free: 900 * GB, total: 1000 * GB },
        ]);
    });

    test("a place that isn't there, or whose space isn't read yet, is left out", () => {
        expect(
            diskSpace([
                place({ id: "drive", kind: "own", name: "Drive" }),
                place({ id: "f1", kind: "folder", name: "Away", available: false, free: 1, total: 2, volume: "usb" }),
            ]),
        ).toEqual([]);
    });

    test("fullness turns at 80% and 90% used", () => {
        expect(fullness({ free: 21, total: 100 })).toBe("ok");
        expect(fullness({ free: 20, total: 100 })).toBe("filling");
        expect(fullness({ free: 10, total: 100 })).toBe("full");
    });
});

describe("a recent file's time", () => {
    const now = new Date(2026, 11, 5, 18, 0).getTime();
    test("today is a time, then Yesterday, then a date with the year once it's another", () => {
        expect(whenLabel(new Date(2026, 11, 5, 9, 30).getTime(), now)).toMatch(/9:30/);
        expect(whenLabel(new Date(2026, 11, 4, 23, 59).getTime(), now)).toBe("Yesterday");
        expect(whenLabel(new Date(2026, 10, 20).getTime(), now)).not.toMatch(/2026/);
        expect(whenLabel(new Date(2025, 10, 20).getTime(), now)).toMatch(/2025/);
    });
});
