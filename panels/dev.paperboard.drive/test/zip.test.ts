// The archive a download of several things is: checked by the system's own
// unzip where it has one, and by its structure everywhere.
import { describe, expect, onTestFinished, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ZipWriter } from "../src/lib/zip";

function temp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drive-zip-"));
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}
const python = ["python3", "python"].find((name) => spawnSync(name, ["--version"]).status === 0);

describe("a zip", () => {
    test("holds folders, files and links, as another program reads them", async () => {
        const dir = temp();
        const file = path.join(dir, "a.zip");
        const zip = await ZipWriter.create(file);
        const big = Buffer.alloc(3_000_000, "abc");
        await zip.folder("Trip", Date.UTC(2026, 5, 1));
        await zip.file("Trip/née.txt", Date.now(), 0o644, [Buffer.from("one")], 3);
        await zip.file("Trip/empty", Date.now(), 0o755, [], 0);
        await zip.file("Trip/big.bin", 0, 0o644, (async function* () { for (let i = 0; i < big.length; i += 65536) yield big.subarray(i, i + 65536); })(), big.length);
        await zip.link("Trip/first", Date.now(), "née.txt");
        // one that was said to be huge has the wider fields, and reads the same
        await zip.file("wide.txt", Date.now(), 0o644, [Buffer.from("wide")], 5e9);
        await zip.finish();
        const bytes = fs.readFileSync(file);
        expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
        expect(bytes.readUInt16LE(bytes.length - 22 + 10)).toBe(6);
        if (!python) return;
        const script = "import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps([[i.filename,i.file_size] for i in z.infolist()]));sys.stdout.write(z.read('wide.txt').decode())";
        const read = spawnSync(python, ["-c", script, file], { encoding: "utf8" });
        expect(read.stderr).toBe("");
        const [list, wide] = read.stdout.split("\n");
        expect(JSON.parse(list!)).toEqual([["Trip/", 0], ["Trip/née.txt", 3], ["Trip/empty", 0], ["Trip/big.bin", big.length], ["Trip/first", Buffer.byteLength("née.txt")], ["wide.txt", 4]]);
        expect(wide).toBe("wide");
    });

    test("over 65,535 entries still says how many it has", async () => {
        const dir = temp();
        const file = path.join(dir, "many.zip");
        const zip = await ZipWriter.create(file);
        for (let i = 0; i < 66_000; i++) await zip.folder(`f${i}`, 0);
        await zip.finish();
        const bytes = fs.readFileSync(file);
        const end = bytes.length - 22 - 20 - 56;
        expect(bytes.readUInt32LE(end)).toBe(0x06064b50);
        expect(bytes.readBigUInt64LE(end + 32)).toBe(66_000n);
    });

    test("a file that fails while it's read is what the pack fails with", async () => {
        const zip = await ZipWriter.create(path.join(temp(), "a.zip"));
        await expect(zip.file("a", 0, 0o644, (async function* () { yield Buffer.alloc(10); throw new Error("the disk went away"); })(), 10)).rejects.toThrow("the disk went away");
        await zip.abandon();
    });
});
