// A zip built by hand, the way the format lays it out, so the tests need no
// archive on disk and no zip library.

export interface ZipFileSpec {
    name: string;
    /** the file's text, stored as it is */
    data?: string;
    /** false writes the name in Latin-1, as a legacy zip tool does */
    utf8?: boolean;
}

export function buildZip(entries: ZipFileSpec[], comment = ""): Uint8Array<ArrayBuffer> {
    const parts: Uint8Array[] = [];
    const directory: Uint8Array[] = [];
    let offset = 0;
    let directorySize = 0;
    const bytes = (view: DataView) => new Uint8Array(view.buffer);
    for (const { name, data = "", utf8 = true } of entries) {
        const nameBytes = utf8 ? new TextEncoder().encode(name) : Uint8Array.from(name, (c) => c.charCodeAt(0));
        const raw = new TextEncoder().encode(data);
        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034b50, true);
        local.setUint16(6, utf8 ? 0x800 : 0, true);
        local.setUint32(18, raw.length, true);
        local.setUint32(22, raw.length, true);
        local.setUint16(26, nameBytes.length, true);
        parts.push(bytes(local), nameBytes, raw);
        const entry = new DataView(new ArrayBuffer(46));
        entry.setUint32(0, 0x02014b50, true);
        entry.setUint16(8, utf8 ? 0x800 : 0, true);
        entry.setUint16(12, (13 << 11) | (30 << 5), true); // 13:30:00
        entry.setUint16(14, ((2024 - 1980) << 9) | (3 << 5) | 9, true); // 9 Mar 2024
        entry.setUint32(20, raw.length, true);
        entry.setUint32(24, raw.length, true);
        entry.setUint16(28, nameBytes.length, true);
        entry.setUint32(42, offset, true);
        directory.push(bytes(entry), nameBytes);
        directorySize += 46 + nameBytes.length;
        offset += 30 + nameBytes.length + raw.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    end.setUint16(20, comment.length, true);
    const all = [...parts, ...directory, bytes(end), new TextEncoder().encode(comment)];
    const out = new Uint8Array(all.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of all) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}
