// Files on their way between a panel and this window. See native/paper/src/files.rs.
import type { PaperFileViewFiles } from "@mileniumhq/paperui";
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
    private saving = 0;
    private last = 0;

    constructor(
        private readonly wire: Wire,
        private readonly lang: string,
    ) {}

    /** Gets a file. Returns what stops that. */
    fetch(file: string, taker: Taker): () => void {
        const stream = OPENER + ++this.last;
        this.coming.set(stream, { file, taker, got: 0 });
        this.ask(stream);
        return () => this.coming.delete(stream) && this.wire.message({ is: "unwatch", stream });
    }

    private ask(stream: number) {
        const { file, got } = this.coming.get(stream)!;
        this.wire.message({ is: "fetch", stream, file, from: got, lang: this.lang });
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

    /** Something is being saved, or the panel may still want some of what was offered. */
    get busy(): boolean {
        return this.saving > 0 || this.offers.size > 0;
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
        if (is === "taken") return this.offers.delete(message.offer) || true;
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
        for (const { taker } of this.coming.values()) taker.failed("");
        this.coming.clear();
    }
}

const HEARTBEAT = 10_000;

/** Saves a file with the browser's own downloads. Rejects when it breaks off. */
async function save(files: Files, file: string): Promise<void> {
    if (!navigator.serviceWorker) throw new Error("this browser has no service workers");
    await navigator.serviceWorker.register("/save.js");
    const { active: worker } = await navigator.serviceWorker.ready;
    // A page that was loaded past its cache has none until it's asked for
    if (!worker) throw new Error("the service worker isn't there");
    const { port1: port, port2: theirs } = new MessageChannel();
    const id = crypto.randomUUID();
    const frame = document.createElement("iframe");
    // It sleeps when it hears nothing, also while a file is on its way
    const heart = setInterval(() => worker.postMessage({}), HEARTBEAT);
    try {
        await new Promise<void>((done, reject) => {
            const waiting: [Uint8Array, () => void][] = [];
            let [wanted, ended] = [false, false];
            const give = () => {
                if (!wanted) return;
                const next = waiting.shift();
                if (next) {
                    wanted = false;
                    port.postMessage({ bytes: next[0] });
                    next[1]();
                } else if (ended) {
                    port.postMessage({});
                    done();
                }
            };
            const stop = files.fetch(file, {
                info: ({ name, size }) => worker.postMessage({ id, name, size }, [theirs]),
                bytes: (bytes, taken) => {
                    waiting.push([bytes.slice(), taken]);
                    give();
                },
                end: () => {
                    ended = true;
                    give();
                },
                failed: (why) => {
                    port.postMessage({ why: why || "it broke off" });
                    reject(new Error(why));
                },
            });
            port.onmessage = ({ data }) => {
                if (data === "ready") {
                    frame.hidden = true;
                    frame.src = `/save/${id}`;
                    document.body.append(frame);
                } else if (data === "more") {
                    wanted = true;
                    give();
                } else if (data === "stop") {
                    // The person stopped it themselves
                    stop();
                    done();
                }
            };
        });
    } finally {
        clearInterval(heart);
        // The browser may still be taking the last of it
        setTimeout(() => frame.remove(), HEARTBEAT);
    }
}
