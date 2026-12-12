// Moving the data folder from Settings: the next start moves it before
// anything opens it, and whatever stops the move, the data is whole in one
// place and that is the place Paperboard uses. Where it is goes in
// location.json in the app data folder, never in the data.
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { tempDir, listTree } from "testkit/fs";
import { locationFile, paperboardDirIn, readFileIfThere } from "@mileniumhq/paperapi/dataDir";
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { cancelDataDirMove, chooseDataDir, makeDataDirMove, MovedWithLeftovers, pendingMove, refusalFor, type Account } from "../../src/main/dataDirMove";

/** a home folder with Paperboard's data in .paperboard, and its app data in .config */
function home(): { home: Account; data: string } {
    const dir = tempDir("pb-home-");
    const home: Account = { home: dir, env: { XDG_CONFIG_HOME: path.join(dir, ".config"), APPDATA: path.join(dir, "AppData", "Roaming") } };
    const data = path.join(dir, ".paperboard");
    fs.mkdirSync(path.join(data, "local"), { recursive: true });
    fs.mkdirSync(path.join(data, "files", "dev.example.worlds"), { recursive: true });
    fs.writeFileSync(path.join(data, "local", "secrets.json"), '{"a":"b"}');
    fs.writeFileSync(path.join(data, "files", "dev.example.worlds", "world.dat"), "the world");
    return { home, data };
}

/** where Paperboard looks, as the daemon and the app do */
const dataDir = (home: Account) => paperboardDirIn(home.home, path.join, readFileIfThere(fs), home.env);
/** the next start, which holds the single-instance lock when it reads the move */
const nextStart = (home: Account, options: { copy?: typeof fs.promises.cp } = {}) => makeDataDirMove(pendingMove(home)!, { account: home, ...options });

const DATA = ["files", "files/dev.example.worlds", "files/dev.example.worlds/world.dat", "local", "local/secrets.json"];
const tree = (dir: string) => listTree(dir);

/** a drive's own folder: no one but the system writes beside it, as in /Volumes or /run/media, so nothing is renamed into it */
const drives: string[] = [];
function drive(): string {
    const parent = tempDir("pb-volumes-");
    const dir = path.join(parent, "External");
    fs.mkdirSync(dir);
    fs.chmodSync(parent, 0o555);
    drives.push(parent);
    return dir;
}
afterEach(() => {
    for (const parent of drives.splice(0)) fs.chmodSync(parent, 0o755);
});

const location = (h: Account) => locationFile(h.home, path.join, h.env);

describe("moving the data folder", () => {
    test("on one disk: renamed whole, and only location.json in the app data says where it went", async () => {
        const { home: h, data } = home();
        const to = path.join(tempDir("pb-elsewhere-"), "Paperboard data");
        chooseDataDir(data, to, true, h);
        // nothing moves until the next start, and until then the old folder is used
        expect(dataDir(h)).toBe(data);
        expect(pendingMove(h)).toEqual({ from: data, to, migrate: true });
        expect(await nextStart(h, { copy: () => Promise.reject(new Error("copied")) })).toBeNull();
        expect(dataDir(h)).toBe(to);
        expect(tree(to)).toEqual(DATA);
        expect(fs.existsSync(data)).toBe(false);
        expect(JSON.parse(fs.readFileSync(location(h), "utf8"))).toEqual({ dir: to });
        expect(pendingMove(h)).toBeNull();
    });

    test("into a drive's own folder: copied inside it, with its progress, then the old folder goes", async () => {
        const { home: h, data } = home();
        const to = drive();
        chooseDataDir(data, to, true, h);
        const seen: Array<{ done: number; total: number }> = [];
        expect(await makeDataDirMove(pendingMove(h)!, { account: h, onProgress: (p) => seen.push(p) })).toBeNull();
        expect(dataDir(h)).toBe(to);
        expect(tree(to)).toEqual(DATA);
        expect(fs.readdirSync(path.dirname(to))).toEqual(["External"]);
        expect(fs.existsSync(data)).toBe(false);
        expect(seen[0]).toEqual({ done: 0, total: DATA.length });
        expect(seen.at(-1)).toEqual({ done: DATA.length, total: DATA.length });
    });

    test("back to .paperboard: location.json goes, and .paperboard is used as it always was", async () => {
        const { home: h, data } = home();
        const away = path.join(tempDir("pb-away-"), "data");
        chooseDataDir(data, away, true, h);
        expect(await nextStart(h)).toBeNull();
        chooseDataDir(away, data, true, h);
        expect(await nextStart(h)).toBeNull();
        expect(dataDir(h)).toBe(data);
        expect(tree(data)).toEqual(DATA);
        expect(fs.existsSync(location(h))).toBe(false);
    });

    test("a copy that fails part way leaves the data whole where it was, and that is what is used", async () => {
        const { home: h, data } = home();
        const to = drive();
        chooseDataDir(data, to, true, h);
        let copies = 0;
        const failing: typeof fs.promises.cp = async (from, into, options) => {
            if (++copies === 2) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
            await fs.promises.cp(from, into, options);
        };
        const error = await nextStart(h, { copy: failing });
        expect(error?.message).toContain("The disk is full.");
        expect(error?.message).toContain("Your data is still where it was.");
        expect(dataDir(h)).toBe(data);
        expect(tree(data)).toEqual(DATA);
        expect(fs.readdirSync(to)).toEqual([]);
        expect(pendingMove(h)).toBeNull();
    });

    test("in Spanish, a failed copy keeps the data whole and says so in Spanish, and a move still happens", async () => {
        setLanguage("es-419");
        try {
            const { home: h, data } = home();
            expect(refusalFor(data, data, true)).toBe("Esa es la carpeta que Paperboard usa ahora.");
            const to = drive();
            chooseDataDir(data, to, true, h);
            let copies = 0;
            const failing: typeof fs.promises.cp = async (from, into, options) => {
                if (++copies === 2) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
                await fs.promises.cp(from, into, options);
            };
            expect((await nextStart(h, { copy: failing }))?.message).toBe("El disco está lleno. Tus datos siguen donde estaban.");
            expect(dataDir(h)).toBe(data);
            expect(tree(data)).toEqual(DATA);
            chooseDataDir(data, to, true, h);
            expect(await nextStart(h)).toBeNull();
            expect(dataDir(h)).toBe(to);
            expect(tree(to)).toEqual(DATA);
        } finally {
            setLanguage("en");
        }
    });

    test("a start that stopped mid copy, or mid way into place, redoes it over what it left", async () => {
        const { home: h, data } = home();
        const to = drive();
        chooseDataDir(data, to, true, h);
        // part copied, and part already moved out of the staging folder
        fs.mkdirSync(path.join(to, ".paperboard-moving", "local"), { recursive: true });
        fs.writeFileSync(path.join(to, ".paperboard-moving", "local", "secrets.json"), "half");
        fs.mkdirSync(path.join(to, "files"));
        fs.writeFileSync(path.join(to, "files", "half.dat"), "half");
        expect(await nextStart(h)).toBeNull();
        expect(fs.readFileSync(path.join(to, "local", "secrets.json"), "utf8")).toBe('{"a":"b"}');
        expect(tree(to)).toEqual(DATA);
    });

    test("cancelled while it waits, the data stays where it is", () => {
        const { home: h, data } = home();
        chooseDataDir(data, path.join(tempDir("pb-cancel-"), "data"), true, h);
        cancelDataDirMove(pendingMove(h)!, h);
        expect(pendingMove(h)).toBeNull();
        expect(dataDir(h)).toBe(data);
        expect(fs.existsSync(location(h))).toBe(false);
        expect(tree(data)).toEqual(DATA);
    });

    test("without moving, this start keeps its folder and the next one uses the other", async () => {
        const { home: h, data } = home();
        const to = path.join(tempDir("pb-fresh-"), "data");
        chooseDataDir(data, to, false, h);
        // what this process writes while it quits still goes where its data is
        expect(dataDir(h)).toBe(data);
        expect(await nextStart(h)).toBeNull();
        expect(dataDir(h)).toBe(to);
        expect(tree(data)).toEqual(DATA);
        expect(pendingMove(h)).toBeNull();
    });

    test("without moving, a folder that filled up with other files since is not used", async () => {
        const { home: h, data } = home();
        const to = tempDir("pb-filled-");
        chooseDataDir(data, to, false, h);
        fs.writeFileSync(path.join(to, "notes.txt"), "mine");
        expect((await nextStart(h))?.message).toContain("has other files in it now");
        expect(dataDir(h)).toBe(data);
        expect(fs.readdirSync(to)).toEqual(["notes.txt"]);
    });

    test("a folder named like ..x inside the data is inside it, and nothing is lost trying", () => {
        const { home: h, data } = home();
        expect(refusalFor(data, path.join(data, "..x"), true)).toBe("That folder is inside the one Paperboard uses now.");
        expect(() => chooseDataDir(data, path.join(data, "..x"), true, h)).toThrow("inside the one Paperboard uses now");
        const outside = path.join(tempDir("pb-dots-"), "..data");
        expect(refusalFor(outside, path.join(outside, "..x"), true)).toBe("That folder is inside the one Paperboard uses now.");
        expect(tree(data)).toEqual(DATA);
    });

    test("a folder inside the data reached through a link is refused, at the choice and again at the start", async () => {
        const { home: h, data } = home();
        const link = path.join(h.home, "pb");
        fs.symlinkSync(data, link);
        const target = path.join(link, "moved");
        expect(refusalFor(data, target, true)).toBe("That folder is inside the one Paperboard uses now.");
        expect(refusalFor(data, link, true)).toBe("That's the folder Paperboard uses now.");
        // a link to a folder inside it
        const inner = path.join(h.home, "worlds");
        fs.symlinkSync(path.join(data, "files", "dev.example.worlds"), inner);
        expect(refusalFor(data, path.join(inner, "moved"), true)).toBe("That folder is inside the one Paperboard uses now.");
        expect(refusalFor(data, path.join(inner, "moved"), false)).toBe("That folder is inside the one Paperboard uses now.");
        fs.rmSync(inner);
        // chosen before the link was made: the start says no and touches nothing
        fs.mkdirSync(path.dirname(location(h)), { recursive: true });
        fs.writeFileSync(location(h), JSON.stringify({ dir: data, moveTo: target }));
        expect((await nextStart(h))?.message).toContain("inside the one Paperboard uses now");
        expect(dataDir(h)).toBe(data);
        expect(tree(data)).toEqual(DATA);
    });

    test("a folder that can't be looked into is refused, not an error", () => {
        const { data } = home();
        const closed = tempDir("pb-closed-");
        fs.chmodSync(closed, 0o000);
        try {
            expect(refusalFor(data, path.join(closed, "inside", "data"), true)).toBe("That folder can't be read.");
            expect(refusalFor(data, closed, true)).toBe("That folder can't be read.");
        } finally {
            fs.chmodSync(closed, 0o755);
        }
    });

    test("a socket a stopped program left in the data is left out of the copy", async () => {
        const { home: h, data } = home();
        fs.mkdirSync(path.join(data, "sockets"));
        const socket = path.join(data, "sockets", "left.sock");
        const server = net.createServer().listen(socket);
        await new Promise((resolve) => server.once("listening", resolve));
        try {
            const to = drive();
            chooseDataDir(data, to, true, h);
            expect(await nextStart(h)).toBeNull();
            expect(tree(to)).toEqual([...DATA, "sockets"].sort());
        } finally {
            server.close();
        }
    });

    test("a copy that can't be taken back still leaves the data used where it is", async () => {
        const { home: h, data } = home();
        const to = drive();
        chooseDataDir(data, to, true, h);
        const failing: typeof fs.promises.cp = async (from, into, options) => {
            await fs.promises.cp(from, into, options);
            // the drive turns read-only part way, so nothing in it can be removed
            fs.chmodSync(to, 0o555);
            throw Object.assign(new Error("EROFS"), { code: "EROFS" });
        };
        try {
            const error = await nextStart(h, { copy: failing });
            expect(error?.message).toContain("That disk is read-only. Your data is still where it was.");
            expect(error?.message).toContain(`What was copied to ${to} couldn't be removed`);
            expect(pendingMove(h)).toBeNull();
            expect(dataDir(h)).toBe(data);
            expect(tree(data)).toEqual(DATA);
        } finally {
            fs.chmodSync(to, 0o755);
        }
    });

    test("a move whose old folder can't be emptied is made, and says what was left", async () => {
        const { home: h, data } = home();
        const to = drive();
        chooseDataDir(data, to, true, h);
        const locked = path.join(data, "files", "dev.example.worlds");
        fs.chmodSync(locked, 0o555);
        try {
            const error = await nextStart(h);
            expect(error).toBeInstanceOf(MovedWithLeftovers);
            expect(error?.message).toContain(`Some files were left in ${data}`);
            expect(dataDir(h)).toBe(to);
            expect(tree(to)).toEqual(DATA);
        } finally {
            // the copy keeps the folder's mode
            for (const dir of [locked, path.join(to, "files", "dev.example.worlds")]) fs.chmodSync(dir, 0o755);
        }
    });

    test("a data folder that isn't there at the start isn't swapped for an empty one", async () => {
        const { home: h, data } = home();
        const unplugged = path.join(tempDir("pb-drive-"), "data");
        const to = tempDir("pb-empty-");
        chooseDataDir(data, unplugged, true, h);
        expect(await nextStart(h)).toBeNull();
        chooseDataDir(unplugged, to, true, h);
        // the drive holding the data isn't mounted yet at login
        fs.renameSync(unplugged, `${unplugged}-away`);
        const error = await nextStart(h);
        expect(error?.message).toContain(`${unplugged} isn't there`);
        expect(dataDir(h)).toBe(unplugged);
        expect(fs.readdirSync(to)).toEqual([]);
        expect(tree(`${unplugged}-away`)).toEqual(DATA);
    });
});

describe("where the data can go", () => {
    test("not where it is, inside it, around it, into a file, or into other files", () => {
        const { home: h, data } = home();
        const other = tempDir("pb-other-");
        fs.writeFileSync(path.join(other, "notes.txt"), "mine");
        const file = path.join(other, "notes.txt");
        expect(refusalFor(data, data, true)).toBe("That's the folder Paperboard uses now.");
        expect(refusalFor(data, path.join(data, "files"), true)).toBe("That folder is inside the one Paperboard uses now.");
        expect(refusalFor(data, h.home, true)).toBe("The folder Paperboard uses now is inside that one.");
        expect(refusalFor(data, "relative/folder", true)).toBe("Choose a full folder path.");
        expect(refusalFor(data, file, false)).toBe("That's a file, not a folder.");
        expect(refusalFor(data, other, true)).toBe("Choose an empty folder to move into.");
        expect(refusalFor(data, other, false)).toContain("holds other files");
        // a folder Paperboard used before is fine to start in, not to move into
        const used = tempDir("pb-used-");
        fs.mkdirSync(path.join(used, "panels"));
        expect(refusalFor(data, used, false)).toBeNull();
        expect(refusalFor(data, used, true)).toBe("Choose an empty folder to move into.");
        expect(() => chooseDataDir(data, other, true, h)).toThrow("Choose an empty folder to move into.");
        expect(fs.existsSync(location(h))).toBe(false);
    });
});
