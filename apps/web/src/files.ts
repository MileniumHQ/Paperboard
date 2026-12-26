// Files on their way between a panel and this window. See packages/paper/src/files.rs.
import { previewMediaType, type PaperFileViewFiles } from "@mileniumhq/paperui";
import type { Wire } from "./screen";

/** A stream with a number from here on is a file. */
const OPENER = 2 ** 30;
export const isFile = (stream: number) => stream >= OPENER;

const PIECE = 64 * 1024;
/** How much may be under way: at first, and then what gets there within `BEHIND`. */
const FIRST = 256 * 1024;
const LEAST = 64 * 1024;
const MOST = 8 * 1024 * 1024;
const BEHIND = 250;

export interface FileInfo {
    name: string;
    /** Of all of it, or null for one that's made as it's sent. */
    size: number | null;
    modified: number;
    live: boolean;
}

export interface Taker {
    /** Again when one that's live begins anew. */
    info?(info: FileInfo): void;
    /** `taken` says that there's room for more. */
    bytes(bytes: Uint8Array, taken: () => void): void;
    end?(): void;
    failed(why: string): void;
}

interface Coming {
    file: string;
    /** The part of it that's wanted. */
    from: number;
    upto: number | null;
    taker: Taker;
    got: number;
    info?: FileInfo;
}

interface Going {
    there: number;
    more?: () => void;
    stopped: boolean;
}

export class Files {
    private readonly coming = new Map<number, Coming>();
    private readonly going = new Map<number, Going>();
    private readonly offers = new Map<string, File[]>();
    /** Who hears that what they wrote in a file is there, or why it isn't, by its offer. */
    private readonly changing = new Map<string, (why?: string) => void>();
    private saving = 0;
    /** Someone wrote something that would be lost with the page. */
    unsaved = false;
    private last = 0;

    constructor(
        private readonly wire: Wire,
        private readonly lang: string,
    ) {}

    /** Gets a file, or a part of it. Returns what stops that. */
    fetch(file: string, taker: Taker, { from, upto }: { from: number; upto: number | null } = { from: 0, upto: null }): () => void {
        const stream = OPENER + ++this.last;
        this.coming.set(stream, { file, from, upto, taker, got: 0 });
        this.ask(stream);
        return () => this.coming.delete(stream) && this.wire.message({ is: "unwatch", stream });
    }

    private ask(stream: number) {
        const { file, from, upto, got } = this.coming.get(stream)!;
        this.wire.message({ is: "fetch", stream, file, from: from + got, upto, lang: this.lang });
    }

    /** Lets the panel fetch files of this window, until it says that they're `Taken`. */
    offer({ files, folders }: PaperFileViewFiles) {
        const offer = String(++this.last);
        this.offers.set(
            offer,
            files.map(({ file }) => file),
        );
        return {
            offer,
            folders,
            files: files.map(({ file, path }, place) => ({ file: `${offer}/${place}`, path, size: file.size, modified: file.lastModified })),
        };
    }

    /** Takes back what was offered, for another view to offer it. */
    takeBack({ offer, files, folders }: ReturnType<Files["offer"]>): PaperFileViewFiles | undefined {
        const own = this.offers.get(offer);
        this.offers.delete(offer);
        return own && { files: own.map((file, place) => ({ file, path: files[place].path })), folders };
    }

    get hasOffers(): boolean {
        return this.offers.size > 0;
    }

    /**
     * Offers what's to be in a file and what was in it. `done` is nothing once that's there, and otherwise why it
     * isn't, which is empty when that was said elsewhere.
     */
    change(contents: [now: Blob, was: Blob]) {
        const offered = this.offer({ files: contents.map((bytes) => ({ file: new File([bytes], ""), path: "" })), folders: [] });
        return { offered, done: new Promise<string | undefined>((done) => this.changing.set(offered.offer, done)) };
    }

    /** Nobody says anymore how these went. */
    private forget() {
        for (const [offer, done] of this.changing) {
            this.offers.delete(offer);
            done("");
        }
        this.changing.clear();
    }

    /** Something is being saved, or the panel may still want some of what was offered. */
    get busy(): boolean {
        return this.saving > 0 || this.hasOffers;
    }

    /** Has the person save a file. */
    async save(file: string) {
        this.saving++;
        try {
            await save(this, file);
        } finally {
            this.saving--;
        }
    }

    /** True for a message that's about a file. */
    hear(message: any): boolean {
        const { is, stream } = message;
        if (is === "taken") {
            this.offers.delete(message.offer);
            this.changing.get(message.offer)?.(message.undone ? (message.why ?? "") : undefined);
            this.changing.delete(message.offer);
            return true;
        }
        if (!isFile(stream)) return false;
        const coming = this.coming.get(stream);
        if (is === "file") {
            if (!coming) return true;
            const again = coming.info;
            coming.info = message.info;
            if (!again || message.info.live) coming.taker.info?.(message.info);
        } else if (is === "noFile") {
            this.coming.delete(stream);
            coming?.taker.failed(message.why);
        } else if (is === "fetch") {
            void this.send(message);
        } else if (is === "drawn") {
            const going = this.going.get(stream);
            if (!going) return true;
            going.there += message.bytes;
            going.more?.();
        } else if (is === "unwatch") {
            this.stop(stream);
        }
        return true;
    }

    bytes(stream: number, bytes: Uint8Array) {
        const coming = this.coming.get(stream);
        if (!coming) return;
        if (!bytes.length) {
            this.coming.delete(stream);
            return coming.taker.end?.();
        }
        coming.got += bytes.length;
        const { length } = bytes;
        coming.taker.bytes(bytes, () => this.wire.message({ is: "drawn", stream, bytes: length }));
    }

    private async send({ stream, file, from, upto }: { stream: number; file: string; from: number; upto: number | null }) {
        const [offer, place] = file.split("/");
        const source = this.offers.get(offer)?.[Number(place)];
        const failed = (why: string) => this.wire.message({ is: "noFile", stream, why });
        if (!source) return failed("no such file");
        const going: Going = { there: 0, stopped: false };
        this.going.set(stream, going);
        const { name, size, lastModified } = source;
        this.wire.message({ is: "file", stream, info: { name, size, modified: lastModified, live: false } });
        let [sent, room] = [0, FIRST];
        // Something that was sent, to see how long it takes to get there
        let mark: [upto: number, since: number] | undefined;
        try {
            for (const end = Math.min(upto ?? size, size); from + sent < end; ) {
                if (mark && going.there >= mark[0]) {
                    const wise = room * Math.min(2, Math.max(0.5, BEHIND / Math.max(1, performance.now() - mark[1])));
                    [room, mark] = [Math.min(MOST, Math.max(LEAST, wise)), undefined];
                }
                if (sent >= going.there + room) {
                    await new Promise<void>((more) => (going.more = more));
                } else {
                    const at = from + sent;
                    const bytes = new Uint8Array(await source.slice(at, Math.min(at + PIECE, end)).arrayBuffer());
                    if (!going.stopped) this.wire.stream(stream, bytes);
                    sent += bytes.length;
                    mark ??= [sent, performance.now()];
                }
                if (going.stopped) return;
            }
            this.wire.stream(stream, new Uint8Array());
        } catch (error) {
            // quiet: the panel says so, to whoever wanted it there
            failed(String(error));
        }
        this.going.delete(stream);
    }

    private stop(stream: number) {
        const going = this.going.get(stream);
        if (!going) return;
        this.going.delete(stream);
        going.stopped = true;
        going.more?.();
    }

    /** The panel knows nothing anymore of what was on its way. */
    reconnected() {
        for (const stream of [...this.going.keys()]) this.stop(stream);
        this.forget();
        for (const [stream, coming] of this.coming) {
            if (coming.info?.live) coming.got = 0;
            else if (coming.got && coming.info?.size == null) {
                this.coming.delete(stream);
                coming.taker.failed("");
                continue;
            }
            this.ask(stream);
        }
    }

    dispose() {
        for (const stream of [...this.going.keys()]) this.stop(stream);
        this.forget();
        for (const { taker } of this.coming.values()) taker.failed("");
        this.coming.clear();
    }
}

const HEARTBEAT = 10_000;

/**
 * Gives a file an address that the browser reads as it likes, until it's taken back with what this returns.
 * `ended` hears that a read is over, with why when it broke off.
 */
export async function lend(files: Files, file: string, save: boolean, ended?: (why?: string) => void): Promise<[address: string, back: () => void]> {
    if (!navigator.serviceWorker) throw new Error("this browser has no service workers");
    await navigator.serviceWorker.register("/files.js");
    const { active: worker } = await navigator.serviceWorker.ready;
    if (!worker) throw new Error("the service worker isn't there");
    const { port1: port, port2: theirs } = new MessageChannel();
    const id = crypto.randomUUID();
    const reads = new Set<() => void>();
    await new Promise((ready) => {
        port.onmessage = ready;
        worker.postMessage({ id }, [theirs]);
    });
    port.onmessage = ({ data, ports: [to] }) => {
        const stop = pass(files, file, data, to, save, (why) => {
            reads.delete(stop);
            ended?.(why);
        });
        reads.add(stop);
    };
    // It sleeps when it hears nothing, also while a file is on its way
    const heart = setInterval(() => worker.postMessage({}), HEARTBEAT);
    const back = () => {
        clearInterval(heart);
        worker.postMessage({ gone: id });
        for (const stop of reads) stop();
    };
    return [`/file/${id}`, back];
}

/** Sends a part of a file to `to`, which asks for each piece with "more". Returns what stops that. */
function pass(files: Files, file: string, part: { from: number; upto: number | null }, to: MessagePort, save: boolean, ended: (why?: string) => void): () => void {
    const waiting: [Uint8Array, () => void][] = [];
    let [wanted, whole] = [false, false];
    const give = () => {
        if (!wanted) return;
        const next = waiting.shift();
        if (next) {
            wanted = false;
            to.postMessage({ bytes: next[0] });
            next[1]();
        } else if (whole) {
            to.postMessage({});
            ended();
        }
    };
    const taker: Taker = {
        info: ({ name, size }) => to.postMessage({ name, size, save, type: save ? "application/octet-stream" : previewMediaType(name) }),
        bytes: (bytes, taken) => {
            waiting.push([bytes.slice(), taken]);
            give();
        },
        end: () => {
            whole = true;
            give();
        },
        failed: (why) => {
            to.postMessage({ why: why || "it broke off" });
            ended(why);
        },
    };
    const stop = files.fetch(file, taker, part);
    to.onmessage = ({ data }) => {
        if (data === "more") {
            wanted = true;
            return give();
        }
        // Whoever read it has enough
        stop();
        ended();
    };
    return stop;
}

/** Saves a file with the browser's own downloads. Rejects when it breaks off. */
async function save(files: Files, file: string): Promise<void> {
    const frame = document.createElement("iframe");
    let back = () => {};
    try {
        await new Promise<void>((done, reject) => {
            const ended = (why?: string) => (why === undefined ? done() : reject(new Error(why)));
            lend(files, file, true, ended).then(([address, end]) => {
                back = end;
                frame.hidden = true;
                frame.src = address;
                document.body.append(frame);
            }, reject);
        });
    } finally {
        back();
        // The browser may still be taking the last of it
        setTimeout(() => frame.remove(), HEARTBEAT);
    }
}

/** All of a file, for what can only be shown whole. */
export function whole(files: Files, file: string, type: string, signal: AbortSignal): Promise<Blob> {
    return new Promise((done, reject) => {
        const parts: BlobPart[] = [];
        const stop = files.fetch(file, {
            bytes: (bytes, taken) => {
                parts.push(bytes.slice());
                taken();
            },
            end: () => done(new Blob(parts, { type })),
            failed: (why) => reject(new Error(why)),
        });
        signal.addEventListener("abort", () => {
            stop();
            reject(signal.reason);
        });
    });
}
