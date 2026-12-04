// Moving the data folder from Settings: the next start moves it before
// anything opens it, and whatever stops the move, the data is whole in one
// place and that is the place Paperboard uses.
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { tempDir, listTree } from "testkit/fs";
import { paperboardDirIn, readFileIfThere } from "@mileniumhq/paperapi/dataDir";
import { chooseDataDir, finishDataDirMove, MoveUnderway, pendingMove, refusalFor } from "../../src/main/dataDirMove";

const free = () => null;

/** a home folder with Paperboard's data in .paperboard */
function home(): { home: string; data: string } {
    const home = tempDir("pb-home-");
    const data = path.join(home, ".paperboard");
    fs.mkdirSync(path.join(data, "local"), { recursive: true });
    fs.mkdirSync(path.join(data, "files", "dev.example.worlds"), { recursive: true });
    fs.writeFileSync(path.join(data, "local", "secrets.json"), '{"a":"b"}');
    fs.writeFileSync(path.join(data, "files", "dev.example.worlds", "world.dat"), "the world");
    return { home, data };
}

/** where Paperboard looks, as the daemon and the app do */
function dataDir(home: string): string {
    const previous = process.env.PAPERBOARD_DIR;
    delete process.env.PAPERBOARD_DIR;
    try {
        return paperboardDirIn(home, path.join, readFileIfThere(fs));
    } finally {
        if (previous !== undefined) process.env.PAPERBOARD_DIR = previous;
    }
}

const DATA = ["files", "files/dev.example.worlds", "files/dev.example.worlds/world.dat", "local", "local/secrets.json"];
/** the data in a folder, leaving out the home folder's location.json */
const tree = (dir: string) => listTree(dir).filter((name) => name !== "location.json");

describe("moving the data folder", () => {
    test("out of the home folder: the data is used from the new folder, and .paperboard keeps only where it went", () => {
        const { home: h, data } = home();
        const to = path.join(tempDir("pb-elsewhere-"), "Paperboard data");
        chooseDataDir(data, to, true, h);
        // nothing moves until the next start, and until then the old folder is used
        expect(dataDir(h)).toBe(data);
        expect(pendingMove(h)).toEqual({ from: data, to, migrate: true });
        expect(finishDataDirMove(free, h)).toBeNull();
        expect(dataDir(h)).toBe(to);
        expect(tree(to)).toEqual(DATA);
        expect(fs.readdirSync(data)).toEqual(["location.json"]);
        expect(fs.readFileSync(path.join(to, "files", "dev.example.worlds", "world.dat"), "utf8")).toBe("the world");
        expect(pendingMove(h)).toBeNull();
    });

    test("between two other folders on one disk, in one rename, and back home again", () => {
        const { home: h, data } = home();
        const first = path.join(tempDir("pb-a-"), "data");
        chooseDataDir(data, first, true, h);
        expect(finishDataDirMove(free, h)).toBeNull();
        const second = path.join(tempDir("pb-b-"), "data");
        chooseDataDir(first, second, true, h);
        // no copy is made: a copy would fail
        expect(finishDataDirMove(free, h, () => { throw new Error("copied"); })).toBeNull();
        expect(dataDir(h)).toBe(second);
        expect(fs.existsSync(first)).toBe(false);
        expect(tree(second)).toEqual(DATA);

        chooseDataDir(second, data, true, h);
        expect(finishDataDirMove(free, h)).toBeNull();
        expect(dataDir(h)).toBe(data);
        expect(tree(data)).toEqual(DATA);
        expect(fs.existsSync(path.join(data, "location.json"))).toBe(false);
        expect(fs.existsSync(second)).toBe(false);
    });

    test("a copy that fails part way leaves the data whole where it was, and that is what is used", () => {
        const { home: h, data } = home();
        const to = path.join(tempDir("pb-full-disk-"), "data");
        chooseDataDir(data, to, true, h);
        let copies = 0;
        const failing: typeof fs.cpSync = (from, into, options) => {
            if (++copies === 2) throw new Error("ENOSPC: no space left on device");
            fs.cpSync(from, into, options);
        };
        const error = finishDataDirMove(free, h, failing);
        expect(error?.message).toContain("no space left on device");
        expect(error?.message).toContain(`Your data is still in ${data}`);
        expect(dataDir(h)).toBe(data);
        expect(tree(data)).toEqual(DATA);
        expect(fs.existsSync(to)).toBe(false);
        expect(pendingMove(h)).toBeNull();
    });

    test("a start that stopped mid copy, or mid way into place, redoes it over what it left", () => {
        const { home: h, data } = home();
        const to = path.join(tempDir("pb-redo-"), "data");
        chooseDataDir(data, to, true, h);
        // part copied, and part already moved out of the staging folder
        fs.mkdirSync(path.join(to, ".paperboard-moving", "local"), { recursive: true });
        fs.writeFileSync(path.join(to, ".paperboard-moving", "local", "secrets.json"), "half");
        fs.mkdirSync(path.join(to, "files"));
        fs.writeFileSync(path.join(to, "files", "half.dat"), "half");
        expect(finishDataDirMove(free, h)).toBeNull();
        expect(fs.readFileSync(path.join(to, "local", "secrets.json"), "utf8")).toBe('{"a":"b"}');
        expect(tree(to)).toEqual(DATA);
    });

    test("into a drive's own folder: the copy fills up inside it, not beside it", () => {
        const { home: h, data } = home();
        const parent = tempDir("pb-volumes-");
        const drive = path.join(parent, "External");
        fs.mkdirSync(drive);
        // like /Volumes or /run/media: no one but the system writes beside the drive
        fs.chmodSync(parent, 0o555);
        try {
            chooseDataDir(data, drive, true, h);
            expect(finishDataDirMove(free, h)).toBeNull();
            expect(dataDir(h)).toBe(drive);
            expect(tree(drive)).toEqual(DATA);
            expect(fs.readdirSync(parent)).toEqual(["External"]);
        } finally {
            fs.chmodSync(parent, 0o755);
        }
    });

    test("a folder something still runs from is left alone", () => {
        const { home: h, data } = home();
        const to = path.join(tempDir("pb-busy-"), "data");
        chooseDataDir(data, to, true, h);
        const error = finishDataDirMove(() => "Paperboard Server still runs from it.", h);
        expect(error?.message).toContain("Paperboard Server still runs from it.");
        expect(dataDir(h)).toBe(data);
        expect(tree(data)).toEqual(DATA);
        expect(fs.existsSync(to)).toBe(false);
    });

    test("without moving, this start keeps its folder and the next one uses the other", () => {
        const { home: h, data } = home();
        const to = path.join(tempDir("pb-fresh-"), "data");
        chooseDataDir(data, to, false, h);
        // what this process writes while it quits still goes where its data is
        expect(dataDir(h)).toBe(data);
        expect(finishDataDirMove(free, h)).toBeNull();
        expect(dataDir(h)).toBe(to);
        expect(tree(data)).toEqual(DATA);
        expect(pendingMove(h)).toBeNull();
    });

    test("without moving, a folder that filled up with other files since is not used", () => {
        const { home: h, data } = home();
        const to = tempDir("pb-filled-");
        chooseDataDir(data, to, false, h);
        fs.writeFileSync(path.join(to, "notes.txt"), "mine");
        expect(finishDataDirMove(free, h)?.message).toContain("holds other files now");
        expect(dataDir(h)).toBe(data);
        expect(fs.readdirSync(to)).toEqual(["notes.txt"]);
    });

    test("a folder named like ..x inside the data is inside it, and nothing is lost trying", () => {
        const { home: h, data } = home();
        expect(refusalFor(data, path.join(data, "..x"), true, h)).toBe("That folder is inside the one Paperboard uses now.");
        expect(() => chooseDataDir(data, path.join(data, "..x"), true, h)).toThrow("inside the one Paperboard uses now");
        const outside = path.join(tempDir("pb-dots-"), "..data");
        expect(refusalFor(outside, path.join(outside, "..x"), true, h)).toBe("That folder is inside the one Paperboard uses now.");
        expect(tree(data)).toEqual(DATA);
    });

    test("a data folder that isn't there at the start isn't swapped for an empty one", () => {
        const { home: h, data } = home();
        const unplugged = path.join(tempDir("pb-drive-"), "data");
        const to = tempDir("pb-empty-");
        chooseDataDir(data, unplugged, true, h);
        expect(finishDataDirMove(free, h)).toBeNull();
        chooseDataDir(unplugged, to, true, h);
        // the drive holding the data isn't mounted yet at login
        fs.renameSync(unplugged, `${unplugged}-away`);
        const error = finishDataDirMove(free, h);
        expect(error?.message).toContain(`${unplugged} isn't there`);
        expect(dataDir(h)).toBe(unplugged);
        expect(fs.readdirSync(to)).toEqual([]);
        expect(tree(`${unplugged}-away`)).toEqual(DATA);
    });

    test("one start makes the move: another waits while it does, and a lock a stopped start left is taken over", () => {
        const { home: h, data } = home();
        const to = path.join(tempDir("pb-lock-"), "data");
        chooseDataDir(data, to, true, h);
        const lock = path.join(data, "moving.lock");
        // another start, still running, copies into the staging folder now
        fs.writeFileSync(lock, String(process.ppid));
        fs.mkdirSync(path.join(to, ".paperboard-moving"), { recursive: true });
        fs.writeFileSync(path.join(to, ".paperboard-moving", "half.dat"), "copying");
        expect(finishDataDirMove(free, h)).toBeInstanceOf(MoveUnderway);
        expect(fs.readFileSync(path.join(to, ".paperboard-moving", "half.dat"), "utf8")).toBe("copying");
        expect(dataDir(h)).toBe(data);
        // that start stopped: its lock is no one's
        fs.writeFileSync(lock, "2147483646");
        expect(finishDataDirMove(free, h)).toBeNull();
        expect(dataDir(h)).toBe(to);
        expect(tree(to)).toEqual(DATA);
        expect(fs.existsSync(lock)).toBe(false);
    });

    test("a move given up before it copies leaves what it found alone", () => {
        const { home: h, data } = home();
        const to = path.join(tempDir("pb-staged-"), "data");
        chooseDataDir(data, to, true, h);
        fs.mkdirSync(path.join(to, ".paperboard-moving"), { recursive: true });
        expect(finishDataDirMove(() => "Paperboard Server still runs from it.", h)).not.toBeNull();
        expect(fs.existsSync(path.join(to, ".paperboard-moving"))).toBe(true);
    });
});

describe("where the data can go", () => {
    test("not where it is, inside it, around it, into a file, or into other files", () => {
        const { home: h, data } = home();
        const other = tempDir("pb-other-");
        fs.writeFileSync(path.join(other, "notes.txt"), "mine");
        const file = path.join(other, "notes.txt");
        expect(refusalFor(data, data, true, h)).toBe("That's the folder Paperboard uses now.");
        expect(refusalFor(data, path.join(data, "files"), true, h)).toBe("That folder is inside the one Paperboard uses now.");
        expect(refusalFor(data, h, true, h)).toBe("The folder Paperboard uses now is inside that one.");
        expect(refusalFor(data, "relative/folder", true, h)).toBe("Choose a full folder path.");
        expect(refusalFor(data, file, false, h)).toBe("That's a file, not a folder.");
        expect(refusalFor(data, other, true, h)).toBe("Choose an empty folder to move into.");
        expect(refusalFor(data, other, false, h)).toContain("holds other files");
        // a folder Paperboard used before is fine to start in, not to move into
        const used = tempDir("pb-used-");
        fs.mkdirSync(path.join(used, "panels"));
        expect(refusalFor(data, used, false, h)).toBeNull();
        expect(refusalFor(data, used, true, h)).toBe("Choose an empty folder to move into.");
        expect(() => chooseDataDir(data, other, true, h)).toThrow("Choose an empty folder to move into.");
        expect(fs.existsSync(path.join(data, "location.json"))).toBe(false);
    });
});
