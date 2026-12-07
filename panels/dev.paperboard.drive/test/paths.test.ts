// Nothing the page or a flow sends reaches outside the drive: not by "..",
// not by an absolute path, not through a link, and not by a name that is
// really a path.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { shortName } from "../src/lib/contract";
import { nameProblem, pathParts } from "../src/lib/drive";
import { openDrive } from "./helpers/drive";

const ESCAPES = ["..", "../outside", "a/../../outside", "./a", "a/./b", "a//b", "a/", "/etc/passwd", "\\etc", "C:\\Windows", "C:/Windows", "a\0b"];

describe("paths", () => {
    test("a path is its parts, and every way out of the drive is refused", () => {
        expect(pathParts("")).toEqual([]);
        expect(pathParts("Photos/2024/beach.jpg")).toEqual(["Photos", "2024", "beach.jpg"]);
        for (const bad of ESCAPES) expect(() => pathParts(bad), bad).toThrow();
        expect(() => pathParts(42)).toThrow("A path is text.");
    });

    test("names that are really paths, or nothing, are refused", () => {
        for (const bad of ["", "   ", ".", "..", "a/b", "a\\b", "a\0b", "tab\there", "x".repeat(256), "é".repeat(128)]) {
            expect(nameProblem(bad), JSON.stringify(bad)).not.toBeNull();
        }
        for (const good of ["notes.md", ".env", "Résumé 2026.pdf", "x".repeat(255), "photo (1).jpg"]) expect(nameProblem(good)).toBeNull();
    });

    test("every call refuses a path that leaves the drive", async () => {
        const { drive, outside } = await openDrive();
        fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
        for (const bad of ["..", "../outside", "../outside/secret.txt", "/etc"]) {
            await expect(drive.list(bad)).rejects.toThrow();
            await expect(drive.stat(bad)).rejects.toThrow();
            await expect(drive.read(bad, 0)).rejects.toThrow();
            await expect(drive.readText(bad)).rejects.toThrow();
            await expect(drive.createFolder(bad, "x")).rejects.toThrow();
            await expect(drive.rename(bad, "x")).rejects.toThrow();
            await expect(drive.delete([bad])).rejects.toThrow();
            await expect(drive.move([bad], "")).rejects.toThrow();
            await expect(drive.writeText(bad, "x")).rejects.toThrow();
            await expect(drive.uploadBegin(bad, "x", 1)).rejects.toThrow();
        }
        expect(fs.readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe("secret");
        expect(fs.readdirSync(outside)).toEqual(["secret.txt"]);
    });

    test("a link out of the drive is not part of it: not listed, read, written through, or deleted through", async () => {
        const { drive, root, outside, put } = await openDrive();
        fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
        put("notes.md", "# Notes");
        fs.symlinkSync(outside, path.join(root, "away"));
        fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "secret.txt"));

        expect((await drive.list("")).map((e) => e.name)).toEqual(["notes.md"]);
        await expect(drive.list("away")).rejects.toThrow("leads outside the drive");
        await expect(drive.read("secret.txt", 0)).rejects.toThrow("leads outside the drive");
        await expect(drive.readText("away/secret.txt")).rejects.toThrow("leads outside the drive");
        await expect(drive.writeText("secret.txt", "overwritten")).rejects.toThrow("leads outside the drive");
        await expect(drive.writeText("away/new.txt", "x")).rejects.toThrow("leads outside the drive");
        await expect(drive.createFolder("away", "x")).rejects.toThrow("leads outside the drive");
        await expect(drive.delete(["away"])).rejects.toThrow("leads outside the drive");
        await expect(drive.move(["notes.md"], "away")).rejects.toThrow("leads outside the drive");
        await expect(drive.uploadBegin("away", "x.txt", 1)).rejects.toThrow("leads outside the drive");

        expect(fs.readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe("secret");
        expect(fs.readdirSync(outside)).toEqual(["secret.txt"]);
        expect(fs.existsSync(path.join(root, "notes.md"))).toBe(true);
    });

    test("a link that stays inside the drive is followed like any folder", async () => {
        const { drive, root, put } = await openDrive();
        put("Photos/beach.jpg", "jpg");
        fs.symlinkSync(path.join(root, "Photos"), path.join(root, "Pictures"));
        expect((await drive.list("Pictures")).map((e) => e.path)).toEqual(["Pictures/beach.jpg"]);
    });

    test("names a path can't carry are refused before anything is made", async () => {
        const { drive, root, put } = await openDrive();
        put("a.txt", "a");
        for (const bad of ["", "..", "a/b", "a\\b", "x".repeat(256)]) {
            await expect(drive.createFolder("", bad)).rejects.toThrow();
            await expect(drive.rename("a.txt", bad)).rejects.toThrow();
            await expect(drive.uploadBegin("", bad, 1)).rejects.toThrow();
        }
        expect(fs.readdirSync(root)).toEqual(["a.txt"]);
    });

    test("the drive itself can't be renamed, moved or deleted", async () => {
        const { drive } = await openDrive();
        await expect(drive.rename("", "x")).rejects.toThrow("whole drive");
        await expect(drive.delete([""])).rejects.toThrow("whole drive");
        await expect(drive.move([""], "")).rejects.toThrow("whole drive");
    });

    test("shortName truncates very long names cleanly and preserves extensions and emoji", () => {
        expect(shortName("short.txt")).toBe("short.txt");
        const longFolder = "A".repeat(254);
        expect(shortName(longFolder)).toBe(`${"A".repeat(47)}…`);
        const longFile = `${"B".repeat(200)}.txt`;
        expect(shortName(longFile)).toBe(`${"B".repeat(43)}….txt`);
        const emojis = "🎉".repeat(60);
        expect(Array.from(shortName(emojis, 10))).toHaveLength(10);
    });
});
