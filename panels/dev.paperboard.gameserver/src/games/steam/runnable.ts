// Whether SteamCMD can run on this computer. Its Linux bootstrap starts a
// 32-bit program, which a 64-bit system runs only with its 32-bit C library
// installed: without it the shell says "cannot execute: required file not
// found" and exits with 127. That is checked before SteamCMD is ever run, and
// said with the package to install.
import fs from "node:fs/promises";
import path from "node:path";
import { unlessMissing } from "../../service/failures";

const PT_INTERP = 3;

/** The program loader an ELF file names (its PT_INTERP), or null when it names none. Throws for a file that isn't ELF. */
export function elfInterpreter(bytes: Uint8Array): string | null {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 52 || view.getUint32(0) !== 0x7f454c46) throw new Error("Not an ELF file");
    const wide = bytes[4] === 2;
    const little = bytes[5] === 1;
    const at = (offset: number) => (wide ? Number(view.getBigUint64(offset, little)) : view.getUint32(offset, little));
    const headers = at(wide ? 0x20 : 0x1c);
    const size = view.getUint16(wide ? 0x36 : 0x2a, little);
    const count = view.getUint16(wide ? 0x38 : 0x2c, little);
    for (let i = 0; i < count; i++) {
        const header = headers + i * size;
        if (header + size > bytes.length) throw new Error("The ELF file is cut short");
        if (view.getUint32(header, little) !== PT_INTERP) continue;
        const offset = at(header + (wide ? 0x08 : 0x04));
        const length = at(header + (wide ? 0x20 : 0x10));
        if (offset + length > bytes.length) throw new Error("The ELF file is cut short");
        return new TextDecoder().decode(bytes.subarray(offset, offset + length)).replace(/\0+$/, "");
    }
    return null;
}

/** What a Linux system calls its 32-bit C library, by /etc/os-release's ID and ID_LIKE. */
export function glibc32Package(osRelease: string): string | null {
    const field = (name: string) => new RegExp(`^${name}=["']?([^"'\\n]*)`, "m").exec(osRelease)?.[1] ?? "";
    const ids = `${field("ID")} ${field("ID_LIKE")}`.split(/\s+/).filter(Boolean);
    if (ids.some((id) => ["arch", "manjaro", "endeavouros"].includes(id))) return "lib32-glibc";
    if (ids.some((id) => ["debian", "ubuntu"].includes(id))) return "libc6:i386";
    if (ids.some((id) => ["fedora", "rhel", "centos"].includes(id))) return "glibc.i686";
    if (ids.some((id) => id === "suse" || id.startsWith("opensuse"))) return "glibc-32bit";
    return null;
}

/**
 * Throws, naming what to install, when the 32-bit SteamCMD in `bin` (the
 * folder steamcmd.sh is in) can't start here because its program loader is
 * missing. `root` stands for the filesystem root, for a test.
 */
export async function assertSteamcmdRuns(bin: string, root = "/"): Promise<void> {
    const program = path.join(bin, "linux32", "steamcmd");
    const bytes = await unlessMissing(fs.readFile(program), null);
    if (bytes === null) throw new Error("SteamCMD's download has no linux32/steamcmd to run");
    const loader = elfInterpreter(bytes);
    if (loader === null || (await unlessMissing(fs.stat(path.join(root, loader)), null)) !== null) return;
    const release = await unlessMissing(fs.readFile(path.join(root, "etc", "os-release"), "utf8"), "");
    const name = glibc32Package(release);
    throw new Error(
        name
            ? `SteamCMD needs 32-bit system libraries that the server's computer doesn't have. Install ${name} with your system's package manager, then try again.`
            : "SteamCMD needs 32-bit system libraries that the server's computer doesn't have. Install the 32-bit glibc package with your system's package manager, then try again.",
    );
}
