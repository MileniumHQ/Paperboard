// The files blocks hand on (PaperAPI's blockFiles.ts). A service sends a
// file's bytes here over HTTP and gets back a BlockFile, a small handle with
// a random ref, which travels through block calls as any value does; the
// bytes stay in this daemon's folder until nobody needs them.
//
// Who may read one: the panel that made it, and each panel a block call
// hands it to. A call's request and answer are walked for files
// (rpc/blocks.ts): the panel called is given those of the request its caller
// may read, and the caller those of the answer. A host credential reads all.
// A ref names nothing else: it's 128 random bits, never a path.
//
// A file kept by another computer is brought here when a call hands it to a
// panel on this one, from that computer's daemon over the pairing, and is
// deleted once the call ends, unless the call gives it back.
//
// How long one is kept: until whoever has it lets go of it (Blocks does when
// its flow's run ends), or a day after it was last made, handed on or read.
// Nothing is kept across a daemon start: what's in the folder then was left
// by one that ended, and goes.
import type * as http from "http";
import * as https from "https";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { Transform } from "stream";
import { pipeline } from "stream/promises";
import { BLOCK_FILE_REF, BLOCK_FILES_PATH, MAX_BLOCK_FILE_RELEASE, blockFilesIn, isBlockFile, isMediaType, type BlockFile } from "@mileniumhq/paperapi/blocksSchema";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { logger } from "../core/logger";
import { ErrorCode } from "../core/protocol";
import { ensurePrivateDir } from "../core/paths";
import { unrefTimer } from "../core/storage";
import type { Peers } from "../peers/peers";
import { PeerRefusal } from "../peers/askPeer";
import { Refusal } from "../rpc/errors";
import type { PaperCraneAuth } from "../security/auth";
import { pinnedTlsOptions } from "../security/pinnedTls";
import { replyText as reply, sendFileStream } from "./dav";

/** how long a file nobody let go of is kept after it was last used */
export const BLOCK_FILE_KEEP_MS = 24 * 60 * 60_000;
const SWEEP_MS = 60 * 60_000;
/** what a file kept here must leave free on the disk, which is the one people's data and worlds are on */
const KEEP_FREE_BYTES = 512 * 1024 * 1024;
/** a file brought from another computer that sends nothing for this long is given up on */
const PULL_IDLE_MS = 60_000;

/** Who asks: a panel by its id, or null for a host credential, which reads every file. */
export type FileReader = string | null;

interface Kept {
    name: string;
    type: string;
    size: number;
    readers: Set<string>;
    usedAt: number;
}

const noRoom = (name: string) => new Refusal(`There isn't room on this computer for ${name}: free up space and try again`, ErrorCode.UNAVAILABLE);

const gone = (name?: string) =>
    new Refusal(`${name ?? "That file"} is no longer kept. A file a block gives lasts until its flow ends, or a day`, ErrorCode.NOT_FOUND);

export class BlockFiles {
    private kept = new Map<string, Kept>();
    // let go of, but still on disk
    private undeleted = new Set<string>();
    private sweeper: ReturnType<typeof setInterval> | null = null;
    private peers: Pick<Peers, "askComputer"> | null = null;

    constructor(
        readonly dir: string,
        /** the id every paired computer knows this one by */
        private readonly ownId: () => string,
        private readonly now: () => number = Date.now,
    ) {}

    /** Starts empty: what an earlier daemon left goes. */
    open(peers: Pick<Peers, "askComputer"> | null): void {
        this.peers = peers;
        fs.rmSync(this.dir, { recursive: true, force: true });
        ensurePrivateDir(this.dir);
        if (!this.sweeper) {
            this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
            unrefTimer(this.sweeper);
        }
    }

    /** The daemon stops: no call can use a file anymore. */
    stop(): void {
        if (this.sweeper) clearInterval(this.sweeper);
        this.sweeper = null;
        this.kept.clear();
        this.undeleted.clear();
        fs.rmSync(this.dir, { recursive: true, force: true });
    }

    /** Deletes what wasn't used for a day, and what couldn't be deleted before. */
    sweep(): void {
        const before = this.now() - BLOCK_FILE_KEEP_MS;
        for (const [ref, kept] of this.kept) if (kept.usedAt < before) void this.delete(ref);
        for (const ref of this.undeleted) {
            this.undeleted.delete(ref);
            void this.delete(ref);
        }
    }

    private pathOf(ref: string): string {
        return path.join(this.dir, ref);
    }

    /** Gone at once for every reader, and settled once it's off the disk or left for the next sweep. */
    private async delete(ref: string): Promise<void> {
        this.kept.delete(ref);
        try {
            await fs.promises.rm(this.pathOf(ref), { force: true });
        } catch (err) {
            // Windows keeps a file another read still has open: the next sweep tries again
            this.undeleted.add(ref);
            logger.warn(`[block-files] ${ref} could not be deleted yet: ${errorMessage(err)}`);
        }
    }

    /** How many bytes a file may still take here. */
    private async room(): Promise<number> {
        const disk = await fs.promises.statfs(this.dir);
        return Math.max(0, disk.bavail * disk.bsize - KEEP_FREE_BYTES);
    }

    private handle(ref: string, kept: Kept): BlockFile {
        return { name: kept.name, type: kept.type, size: kept.size, ref, computer: this.ownId() };
    }

    /** One kept here that `as` may read, used now; a refusal otherwise, the same whether it's gone or never theirs. */
    private readable(ref: string, as: FileReader, name?: string): Kept {
        const kept = BLOCK_FILE_REF.test(ref) ? this.kept.get(ref) : undefined;
        if (!kept || (as !== null && !kept.readers.has(as))) throw gone(name);
        kept.usedAt = this.now();
        return kept;
    }

    // ── what panels send and read ──

    /** Keeps the bytes of a request's body; the file it is, for its sender. */
    async receive(req: http.IncomingMessage, as: FileReader, name: string, type: string, signal?: AbortSignal): Promise<BlockFile> {
        if (!name.trim() || name.length > 255) throw new Refusal(`A file's name is 1 to 255 characters`, ErrorCode.INVALID_PARAMS);
        if (!isMediaType(type)) throw new Refusal(`A file's media type is written as image/png`, ErrorCode.INVALID_PARAMS);
        const room = await this.room();
        const said = Number(req.headers["content-length"]);
        if (said > room) throw noRoom(name);
        const ref = crypto.randomBytes(16).toString("hex");
        let size = 0;
        // a stream says no size ahead: it's stopped once it would leave the disk too full
        const counter = new Transform({
            transform(chunk: Buffer, _encoding, done) {
                size += chunk.length;
                done(size > room ? noRoom(name) : null, chunk);
            },
        });
        try {
            await pipeline(req, counter, fs.createWriteStream(this.pathOf(ref), { flags: "wx", mode: 0o600 }), { signal });
        } catch (err) {
            await fs.promises.rm(this.pathOf(ref), { force: true });
            throw err;
        }
        const kept: Kept = { name, type, size, readers: new Set(as === null ? [] : [as]), usedAt: this.now() };
        this.kept.set(ref, kept);
        return this.handle(ref, kept);
    }

    /** The bytes of a file `as` may read, as the answer to a request. */
    serve(computer: string, ref: string, as: FileReader, res: http.ServerResponse): void {
        if (computer !== this.ownId()) throw new Refusal("That file is kept by another computer. Hand it to a block there", ErrorCode.NOT_FOUND);
        const kept = this.readable(ref, as);
        const body = fs.createReadStream(this.pathOf(ref));
        body.once("open", () => {
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(kept.size), "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
            sendFileStream(res, body);
        });
        body.once("error", (err) => {
            if (res.headersSent) res.destroy(err);
            else reply(res, 404, gone(kept.name).message);
        });
    }

    /**
     * Lets go of files: whoever may read one may delete it. Another
     * computer's are let go of there, for `as`. How many went.
     */
    async release(files: readonly { ref: string; computer: string }[], as: FileReader): Promise<number> {
        if (files.length > MAX_BLOCK_FILE_RELEASE) throw new Refusal(`One release names at most ${MAX_BLOCK_FILE_RELEASE} files`, ErrorCode.INVALID_PARAMS);
        const deleting: Promise<void>[] = [];
        const elsewhere = new Map<string, { ref: string; computer: string }[]>();
        for (const file of files) {
            if (file.computer !== this.ownId()) {
                elsewhere.set(file.computer, [...(elsewhere.get(file.computer) ?? []), file]);
                continue;
            }
            const kept = this.kept.get(file.ref);
            if (!kept || (as !== null && !kept.readers.has(as))) continue;
            deleting.push(this.delete(file.ref));
        }
        // answered once they're off the disk
        await Promise.all(deleting);
        let released = deleting.length;
        const there = await Promise.all(
            [...elsewhere].map(async ([computer, theirs]) => {
                if (!this.peers) throw new Refusal("Files kept by another computer can't be let go of: this one has none paired", ErrorCode.NOT_FOUND);
                const { answer } = await this.peers.askComputer(computer, "blocks:file-release", { files: theirs, ...(as === null ? {} : { as }) });
                return (answer as { released: number }).released;
            }),
        );
        return released + there.reduce((sum, n) => sum + n, 0);
    }

    /** What a file is, for another computer's daemon bringing it to `panelId` there, which must be able to read it. */
    lend(ref: string, panelId: FileReader): { name: string; type: string; size: number } {
        const { name, type, size } = this.readable(ref, panelId);
        return { name, type, size };
    }

    // ── block calls ──

    /**
     * The request of a call `caller` makes to `callee`, with its files given
     * to `callee`: one kept by another computer is brought here first. What
     * was brought is deleted by `settle`, once the call ends.
     */
    async handOn(request: unknown, caller: FileReader, callee: string, signal?: AbortSignal): Promise<{ request: unknown; brought: string[] }> {
        const files = blockFilesIn(request);
        if (files.length === 0) return { request, brought: [] };
        const brought: string[] = [];
        const swap = new Map<string, BlockFile>();
        try {
            for (const file of files) {
                if (swap.has(file.ref)) continue;
                if (file.computer === this.ownId()) {
                    this.readable(file.ref, caller, file.name).readers.add(callee);
                    continue;
                }
                const here = await this.bring(file, caller, signal);
                brought.push(here.ref);
                this.kept.get(here.ref)!.readers.add(callee);
                swap.set(file.ref, here);
            }
        } catch (err) {
            await Promise.all(brought.map((ref) => this.delete(ref)));
            throw err;
        }
        return { request: swap.size ? replaceFiles(request, swap) : request, brought };
    }

    /** The answer `callee` gave `caller`: its files are given to the caller, and what was brought for the call goes unless the answer holds it. */
    async settle(brought: readonly string[], answer: unknown, callee: string, caller: FileReader): Promise<void> {
        const answered = new Set<string>();
        for (const file of blockFilesIn(answer)) {
            if (file.computer !== this.ownId()) continue;
            const kept = this.kept.get(file.ref);
            if (!kept || !kept.readers.has(callee)) continue;
            answered.add(file.ref);
            kept.usedAt = this.now();
            if (caller !== null) kept.readers.add(caller);
        }
        await Promise.all(brought.filter((ref) => !answered.has(ref)).map((ref) => this.delete(ref)));
    }

    /** A file another computer keeps, copied here for a call; `caller` must be able to read it there. */
    private async bring(file: BlockFile, caller: FileReader, signal?: AbortSignal): Promise<BlockFile> {
        signal?.throwIfAborted();
        if (!this.peers) throw new Refusal(`${file.name} is kept by another computer, and this one has none paired`, ErrorCode.NOT_FOUND);
        let asked: Awaited<ReturnType<Peers["askComputer"]>>;
        try {
            asked = await this.peers.askComputer(file.computer, "blocks:file-lend", { ref: file.ref, panelId: caller });
        } catch (err) {
            if (err instanceof PeerRefusal || err instanceof Refusal) throw new Refusal(`${file.name}: ${err.message}`, ErrorCode.NOT_FOUND);
            throw new Refusal(`${file.name} is kept by a computer that can't be reached. Make sure it's on and connected`, ErrorCode.UNAVAILABLE);
        }
        const { name, type, size } = asked.answer as { name: string; type: string; size: number };
        if (size > (await this.room())) throw noRoom(name);
        const ref = crypto.randomBytes(16).toString("hex");
        const host = asked.host.includes(":") && !asked.host.startsWith("[") ? `[${asked.host}]` : asked.host;
        try {
            await download(`https://${host}:${asked.port}${BLOCK_FILES_PATH}/${encodeURIComponent(file.computer)}/${file.ref}`, asked.token, asked.cert, this.pathOf(ref), size, signal);
        } catch (err) {
            await fs.promises.rm(this.pathOf(ref), { force: true });
            if (signal?.aborted) throw signal.reason;
            throw new Refusal(`${file.name} didn't come from the computer that keeps it: ${errorMessage(err)}`, ErrorCode.UNAVAILABLE);
        }
        const kept: Kept = { name, type, size, readers: new Set(caller === null ? [] : [caller]), usedAt: this.now() };
        this.kept.set(ref, kept);
        return this.handle(ref, kept);
    }
}

/** A value with each file named in `swap` in its place. */
function replaceFiles(value: unknown, swap: Map<string, BlockFile>): unknown {
    if (!value || typeof value !== "object") return value;
    if (isBlockFile(value)) return swap.get(value.ref) ?? value;
    if (Array.isArray(value)) return value.map((v) => replaceFiles(v, swap));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replaceFiles(v, swap)]));
}

/** Streams a paired computer's file to `target`, which must end up exactly `size` bytes. */
function download(url: string, token: string, cert: string, target: string, size: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        let answered: http.IncomingMessage | null = null;
        const req = https.get(url, { headers: { Authorization: `Bearer ${token}` }, agent: false, signal, ...pinnedTlsOptions(cert) }, (res) => {
            answered = res;
            if (res.statusCode !== 200) {
                res.resume();
                reject(new Error(`it answered ${res.statusCode}`));
                return;
            }
            let got = 0;
            const counter = new Transform({
                transform(chunk: Buffer, _encoding, done) {
                    got += chunk.length;
                    if (got > size) done(new Error(`it sent more than the ${size} bytes it said`));
                    else done(null, chunk);
                },
            });
            pipeline(res, counter, fs.createWriteStream(target, { flags: "wx", mode: 0o600 }), { signal }).then(
                () => (got === size ? resolve() : reject(new Error(`it sent ${got} of ${size} bytes`))),
                reject,
            );
        });
        req.setTimeout(PULL_IDLE_MS, () => req.destroy(new Error("it stopped sending")));
        // once it answers, only the pipeline settles, after the file it writes is closed
        req.on("error", (err) => (answered ? answered.destroy(err) : reject(err)));
    });
}

const stores = new WeakMap<object, BlockFiles>();

/** The one store of a daemon, by its engine. */
export function blockFilesFor(engine: object, make?: () => BlockFiles): BlockFiles {
    let store = stores.get(engine);
    if (!store) {
        if (!make) throw new Error("The block files aren't open yet");
        store = make();
        stores.set(engine, store);
    }
    return store;
}

/** Who a request is from, by its Bearer credential; undefined when it's no one's, and a relay (a page served from another computer) is no one here. */
export function readerOf(auth: PaperCraneAuth, req: http.IncomingMessage): FileReader | undefined {
    if (auth.noAuth) return null;
    const header = req.headers.authorization ?? "";
    if (!/^Bearer\s+/i.test(header)) return undefined;
    const entry = auth.resolveToken(header.replace(/^Bearer\s+/i, "").trim());
    if (!entry || entry.relayTo) return undefined;
    return entry.panelId ?? null;
}

/** /block-files: POST ?name=&type= keeps a file, GET /<computer>/<ref> reads one. */
export async function handleBlockFileRequest(store: BlockFiles, auth: PaperCraneAuth, req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const as = readerOf(auth, req);
    if (as === undefined) {
        req.resume();
        reply(res, 401, "Unauthorized", { "WWW-Authenticate": 'Bearer realm="Paperboard Server"' });
        return;
    }
    const method = (req.method || "GET").toUpperCase();
    const rest = url.pathname.slice(BLOCK_FILES_PATH.length);
    try {
        if (method === "POST" && rest === "") {
            const abort = new AbortController();
            req.once("aborted", () => abort.abort(new Error("The upload was cut off")));
            const file = await store.receive(req, as, url.searchParams.get("name") ?? "", url.searchParams.get("type") ?? "", abort.signal);
            res.writeHead(201, { "Content-Type": "application/json" });
            res.end(JSON.stringify(file));
            return;
        }
        const parts = rest.split("/");
        if (method === "GET" && parts.length === 3 && parts[0] === "") {
            let computer: string;
            try {
                computer = decodeURIComponent(parts[1]!);
            } catch {
                reply(res, 400, "Malformed computer id"); // quiet: answered as a bad request
                return;
            }
            store.serve(computer, parts[2]!, as, res);
            return;
        }
        req.resume();
        reply(res, 405, "Keep a file with POST, read one with GET /<computer>/<ref>", { Allow: "GET, POST" });
    } catch (err) {
        req.resume();
        if (res.headersSent) {
            res.destroy();
            return;
        }
        if (err instanceof Refusal) {
            reply(res, err.code === ErrorCode.NOT_FOUND ? 404 : err.code === ErrorCode.INVALID_PARAMS ? 400 : 503, err.message);
            return;
        }
        logger.warn("[block-files] request failed:", errorMessage(err));
        reply(res, 500, `The file couldn't be kept: ${errorMessage(err)}`);
    }
}
