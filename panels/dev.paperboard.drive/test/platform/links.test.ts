// What becomes of links when they're copied. CI runs these on every release
// target: Windows makes a link to a folder another way, and can refuse one.
import { describe, expect, onTestFinished, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { setUpTransfers } from "../helpers/transfers";

const names = (root: string) => fs.readdirSync(root).sort();

describe("links", () => {
    for (const where of ["here", "on another computer"] as const) {
        test(`one that leads to something copied with it is made again, from a place ${where}; any other is left, and told of`, async () => {
            const { a, b, bring, remote, linksLeft } = await setUpTransfers();
            a.put("Trip/day/one.txt", "one");
            a.put("other.txt", "other");
            fs.symlinkSync(path.join("day", "one.txt"), path.join(a.root, "Trip/first"), "file");
            fs.symlinkSync(path.join("..", "Trip", "day"), path.join(a.root, "Trip/days"), "dir");
            fs.symlinkSync(path.join("..", "other.txt"), path.join(a.root, "Trip/beside"), "file");
            fs.symlinkSync(path.join(a.root, "Trip/day/one.txt"), path.join(a.root, "Trip/absolute"), "file");
            await bring({ paths: ["Trip"], ...(where === "here" ? {} : { from: { remote } }) });
            expect(names(path.join(b.root, "Trip"))).toEqual(["day", "days", "first"]);
            expect(fs.readlinkSync(path.join(b.root, "Trip/first"))).toBe(path.join("day", "one.txt"));
            expect(fs.readFileSync(path.join(b.root, "Trip/first"), "utf8")).toBe("one");
            expect(names(path.join(b.root, "Trip/days"))).toEqual(["one.txt"]);
            expect(linksLeft).toEqual([2]);
        });

        test(`one on its own arrives as what it leads to, from a place ${where}, and moving it leaves that`, async () => {
            const { a, b, bring, remote } = await setUpTransfers();
            a.put("day/one.txt", "one");
            fs.symlinkSync(path.join("day", "one.txt"), path.join(a.root, "first.txt"), "file");
            fs.symlinkSync("day", path.join(a.root, "days"), "dir");
            await bring({ paths: ["first.txt", "days"], effect: "move", ...(where === "here" ? {} : { from: { remote } }) });
            expect(fs.lstatSync(path.join(b.root, "first.txt")).isFile()).toBe(true);
            expect(fs.readFileSync(path.join(b.root, "days/one.txt"), "utf8")).toBe("one");
            expect(names(a.root)).toEqual(["day"]);
            expect(names(path.join(a.root, "day"))).toEqual(["one.txt"]);
        });
    }

    test("where none can be made, the rest is copied, and a move keeps the originals", async () => {
        const { a, b, bring, remote, linksLeft, shown } = await setUpTransfers();
        a.put("Trip/one.txt", "one");
        fs.symlinkSync("one.txt", path.join(a.root, "Trip/first"), "file");
        const refused = spyOn(fs.promises, "symlink").mockRejectedValue(Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }));
        onTestFinished(() => refused.mockRestore());
        await bring({ paths: ["Trip"] });
        expect(names(path.join(b.root, "Trip"))).toEqual(["one.txt"]);
        expect(linksLeft).toEqual([1]);
        await bring({ paths: ["Trip"], effect: "move", exists: "both", from: { remote } });
        expect(shown()[0]?.error).toContain("the originals weren't removed: a link in them couldn't be copied");
        expect(names(path.join(a.root, "Trip"))).toEqual(["first", "one.txt"]);
    });
});
