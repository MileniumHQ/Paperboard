import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { assertSteamcmdRuns, elfInterpreter, glibc32Package } from "../src/games/steam/runnable";
import { tempDir, writeTree } from "./helpers/tmp";

/** A 32-bit little-endian ELF program with one program header: PT_INTERP, naming `loader`. */
function elf32(loader: string): Uint8Array {
    const name = new TextEncoder().encode(`${loader}\0`);
    const bytes = new Uint8Array(52 + 32 + name.length);
    const view = new DataView(bytes.buffer);
    bytes.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1]);
    view.setUint32(0x1c, 52, true); // e_phoff
    view.setUint16(0x2a, 32, true); // e_phentsize
    view.setUint16(0x2c, 1, true); // e_phnum
    view.setUint32(52, 3, true); // p_type: PT_INTERP
    view.setUint32(52 + 4, 84, true); // p_offset
    view.setUint32(52 + 16, name.length, true); // p_filesz
    bytes.set(name, 84);
    return bytes;
}

// SteamCMD's Linux program is 32-bit: a computer without 32-bit glibc can't start it, and is told what to install
describe("SteamCMD on a computer without 32-bit libraries", () => {
    test("the loader a program names is read from its ELF header, 32- and 64-bit", () => {
        expect(elfInterpreter(elf32("/lib/ld-linux.so.2"))).toBe("/lib/ld-linux.so.2");
        // this test's own runtime: a 64-bit program whose loader is there
        const own = elfInterpreter(fs.readFileSync(process.execPath));
        if (process.platform === "linux") expect(own && fs.existsSync(own)).toBeTruthy();
        expect(() => elfInterpreter(new TextEncoder().encode("#!/bin/sh\necho not a program\n".padEnd(64)))).toThrow("Not an ELF file");
    });

    test("a missing loader stops SteamCMD before it runs, naming the package for the system", async () => {
        const root = tempDir();
        const bin = path.join(root, "workspace", "steamcmd");
        writeTree(bin, { "linux32/steamcmd": elf32("/lib/ld-linux.so.2") });
        writeTree(root, { "etc/os-release": 'NAME="Arch Linux"\nID=arch\n' });
        await expect(assertSteamcmdRuns(bin, root)).rejects.toThrow("Install lib32-glibc with your system's package manager");
        writeTree(root, { "etc/os-release": 'NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n' });
        await expect(assertSteamcmdRuns(bin, root)).rejects.toThrow("Install libc6:i386");
        // a system this doesn't know still hears what is missing
        writeTree(root, { "etc/os-release": "ID=plan9\n" });
        await expect(assertSteamcmdRuns(bin, root)).rejects.toThrow("Install the 32-bit glibc package");
        // installed, it runs
        writeTree(root, { "lib/ld-linux.so.2": "loader" });
        await expect(assertSteamcmdRuns(bin, root)).resolves.toBeUndefined();
    });

    test("each family of systems is named its own package", () => {
        expect(glibc32Package("ID=fedora\n")).toBe("glibc.i686");
        expect(glibc32Package('ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"\n')).toBe("glibc-32bit");
        expect(glibc32Package("ID=endeavouros\nID_LIKE=arch\n")).toBe("lib32-glibc");
        expect(glibc32Package("ID=linuxmint\nID_LIKE=\"ubuntu debian\"\n")).toBe("libc6:i386");
        expect(glibc32Package("")).toBeNull();
    });
});
