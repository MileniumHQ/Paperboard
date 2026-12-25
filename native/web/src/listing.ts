// What a file view shows: every folder that's open in it, kept up by the panel for as long as it is.
import type { PaperFileViewEntry } from "@mileniumhq/paperui";
import type { Files } from "./files";

interface Row {
    path: string;
    name?: string;
    kind: "file" | "folder";
    size?: number;
    count?: number;
    modified?: number;
    place?: string;
    icon?: string;
    picture?: string;
    /** What to show instead of a photo that browsers can't draw. */
    drawn?: string;
    /** When a photo was taken, as the clock showed it there: as if that were UTC. */
    when?: number;
    /** Photos with less of this are first. */
    rank?: number;
    badge?: { icon: string; label: string; tone?: "success" | "warning" | "danger" };
    tags?: string[];
    disabled?: boolean;
}

/** One of a view. A photo has when it was taken. */
export type Entry = PaperFileViewEntry & { when?: number; rank: number; tagged: number };

/** Names a file to the panel. */
export interface Ref {
    list: string;
    path: string;
    kind: "file" | "folder";
}

/** What one of the lists says of one folder. */
class List {
    readonly rows = new Map<string, Row>();
    whole = false;
    /** Said below the files. While it isn't `whole`, they're still looked for. */
    note = "";
    why = "";
    private rest = "";
    private text = new TextDecoder();
    private readonly stop: () => void;

    constructor(files: Files, file: string, changed: () => void) {
        this.stop = files.fetch(file, {
            info: () => {
                this.rows.clear();
                [this.rest, this.whole, this.text] = ["", false, new TextDecoder()];
            },
            bytes: (bytes, taken) => {
                const lines = (this.rest + this.text.decode(bytes, { stream: true })).split("\n");
                this.rest = lines.pop()!;
                for (const line of lines) {
                    const { put, gone, whole, note } = JSON.parse(line) as { put: Row[]; gone: string[]; whole: boolean; note?: string };
                    for (const path of gone) this.rows.delete(path);
                    for (const row of put) this.rows.set(row.path, row);
                    this.whole ||= whole;
                    this.note = note ?? this.note;
                }
                taken();
                if (this.isKnown() && lines.length) changed();
            },
            failed: (why) => {
                this.why = why;
                changed();
            },
        });
    }

    isKnown() {
        return this.whole || !!this.why || !!this.note;
    }

    dispose() {
        if (!this.why) this.stop();
    }
}

interface Folder {
    lists: List[];
    waiting: (() => void)[];
}

export class Listing {
    private readonly folders = new Map<string, Folder>();
    private gone = false;
    /** One stays the same for as long as its row does, so that what's drawn of it can too. */
    private readonly entries = new WeakMap<Row, Entry>();

    constructor(
        private readonly files: Files,
        private readonly names: string[],
        /** This folder isn't what it was when it was last asked for. */
        private readonly changed: (folder: string) => void,
    ) {}

    /** What's in a folder now, once that's known. Nothing once this was let go. */
    async list(folder: string): Promise<Entry[]> {
        let own = this.folders.get(folder);
        if (!own || own.lists.every((list) => list.why)) {
            own = { lists: [], waiting: [] };
            this.folders.set(folder, own);
            const { waiting } = own;
            const changed = () => (waiting.length ? waiting.splice(0).forEach((go) => go()) : this.changed(folder));
            own.lists = this.names.map((name) => new List(this.files, `${name}/${folder}`, changed));
        }
        const { lists, waiting } = own;
        while (!this.gone && !lists.every((list) => list.isKnown())) await new Promise<void>((go) => waiting.push(go));
        if (lists.length && lists.every((list) => list.why)) throw new Error(lists[0].why);
        return lists.flatMap((list, at) => [...list.rows.values()].map((row) => this.entry(at, row)));
    }

    /** Whether some of what's in a folder is still looked for, what's said of it, and why some isn't there. */
    about(folder: string): { looking: boolean; notes: string[]; failed: string[] } {
        const lists = this.folders.get(folder)?.lists ?? [];
        if (lists.every((list) => list.why)) return { looking: false, notes: [], failed: [] };
        const all = (what: "note" | "why") => [...new Set(lists.map((list) => list[what]).filter(Boolean))];
        return { looking: lists.some((list) => !list.whole && !list.why), notes: all("note"), failed: all("why") };
    }

    /** Where several lists are shown as one, each has its own paths. */
    private entry(at: number, row: Row): Entry {
        let own = this.entries.get(row);
        if (!own) {
            const { path, name, place, tags: _, drawn: _drawn, ...rest } = row;
            own = { rank: 0, ...rest, path: this.names.length > 1 ? `${at}/${path}` : path, name: name ?? path.slice(path.lastIndexOf("/") + 1), where: place || undefined, tagged: row.tags?.length ?? 0 } as Entry;
            this.entries.set(row, own);
        }
        return own;
    }

    private row(path: string): [at: number, row: Row] | undefined {
        const cut = path.indexOf("/");
        const [at, own] = this.names.length > 1 ? [Number(path.slice(0, cut)), path.slice(cut + 1)] : [0, path];
        const folders = [...this.folders.values()];
        const row = folders.map((folder) => folder.lists[at]?.rows.get(own)).find((row) => row);
        return row && [at, row];
    }

    /** The one with this path in the view. */
    ref(path: string): Ref | undefined {
        const [at, row] = this.row(path) ?? [];
        return row && { list: this.names[at!], path: row.path, kind: row.kind };
    }

    tags(path: string): string[] {
        return this.row(path)?.[1].tags ?? [];
    }

    /** What to get instead of a photo that browsers can't draw. */
    drawn(path: string): string | undefined {
        const [at, row] = this.row(path) ?? [];
        return row?.drawn && `${this.names[at!].split("/", 1)}/${row.drawn}`;
    }

    /** What to get the small picture of one by, when it has one. */
    picture(path: string): string | undefined {
        const [at, row] = this.row(path) ?? [];
        return row?.picture && `${this.names[at!].split("/", 1)}/${row.picture}`;
    }

    /** Lets go of every folder that isn't in this one. */
    keep(folder: string) {
        for (const [path, own] of this.folders) {
            if (path === folder || !folder || path.startsWith(`${folder}/`)) continue;
            this.folders.delete(path);
            for (const list of own.lists) list.dispose();
        }
    }

    dispose() {
        this.gone = true;
        for (const { lists, waiting } of this.folders.values()) {
            for (const list of lists) list.dispose();
            waiting.forEach((go) => go());
        }
        this.folders.clear();
    }
}
