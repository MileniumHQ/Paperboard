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
    badge?: { icon: string; label: string; tone?: "success" | "warning" | "danger" };
    disabled?: boolean;
}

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
                    const { put, gone, whole } = JSON.parse(line) as { put: Row[]; gone: string[]; whole: boolean };
                    for (const path of gone) this.rows.delete(path);
                    for (const row of put) this.rows.set(row.path, row);
                    this.whole ||= whole;
                }
                taken();
                if (this.whole && lines.length) changed();
            },
            failed: (why) => {
                this.why = why;
                changed();
            },
        });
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

    constructor(
        private readonly files: Files,
        private readonly names: string[],
        /** This folder isn't what it was when it was last asked for. */
        private readonly changed: (folder: string) => void,
    ) {}

    /** What's in a folder now, once that's known. */
    async list(folder: string): Promise<PaperFileViewEntry[]> {
        let own = this.folders.get(folder);
        if (!own || own.lists.every((list) => list.why)) {
            own = { lists: [], waiting: [] };
            this.folders.set(folder, own);
            const { waiting } = own;
            const changed = () => (waiting.length ? waiting.splice(0).forEach((go) => go()) : this.changed(folder));
            own.lists = this.names.map((name) => new List(this.files, `${name}/${folder}`, changed));
        }
        const { lists, waiting } = own;
        while (!lists.every((list) => list.whole || list.why)) await new Promise<void>((go) => waiting.push(go));
        if (lists.length && lists.every((list) => list.why)) throw new Error(lists[0].why);
        return lists.flatMap((list, at) => [...list.rows.values()].map((row) => this.entry(at, row)));
    }

    /** Where several lists are shown as one, each has its own paths. */
    private entry(at: number, { path, name, place, ...row }: Row): PaperFileViewEntry {
        return { ...row, path: this.names.length > 1 ? `${at}/${path}` : path, name: name ?? path.slice(path.lastIndexOf("/") + 1), where: place || undefined } as PaperFileViewEntry;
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
        for (const { lists } of this.folders.values()) for (const list of lists) list.dispose();
        this.folders.clear();
    }
}
