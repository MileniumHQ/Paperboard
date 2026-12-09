// A block's file, moved over HTTP: a service sends its bytes to this
// computer's daemon, which keeps them and gives a BlockFile, a small handle
// that travels as any value does. The service a file is handed to reads its
// bytes back the same way. Nothing large crosses the WebSocket or sits in the
// Blocks panel's memory, so a file is as big as the disk lets it be.
//
// Service-only: a page has no HTTP route to its daemon.
import { isBlockFile, isMediaType, type BlockFile } from "./blocksSchema";
import { getTransport } from "./ipc";
import { nodeBuiltin } from "./transport/socket";

/** Where a daemon takes and gives block files, over HTTP. */
export const BLOCK_FILES_PATH = "/block-files";

const RELEASE_AT_ONCE = 1024;

/** What a block's file is made from: its bytes, a stream of them, or a file on this computer. */
export type BlockFileSource = Uint8Array | ReadableStream<Uint8Array> | { path: string };

/** A size as a person reads it: "340 KB". */
function sizeText(bytes: number): string {
    if (bytes < 1024) return `${bytes} bytes`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
    return `${Math.round((bytes / (1024 * 1024 * 1024)) * 10) / 10} GB`;
}

/** Why the daemon refused, as it said it. */
async function refusal(response: Response, what: string): Promise<Error> {
    const said = (await response.text().catch(() => "")).trim(); // quiet: a refusal whose body can't be read is still said by its status
    return new Error(`${what} failed: ${said || `HTTP ${response.status}`}`);
}

async function bodyOf(from: BlockFileSource): Promise<Uint8Array | ReadableStream<Uint8Array>> {
    if (from instanceof Uint8Array || from instanceof ReadableStream) return from;
    const fs = await nodeBuiltin("fs");
    const stream = await nodeBuiltin("stream");
    const stat = await fs.promises.stat(from.path);
    if (!stat.isFile()) throw new Error(`${from.path} isn't a file`);
    return stream.Readable.toWeb(fs.createReadStream(from.path)) as unknown as ReadableStream<Uint8Array>;
}

/**
 * Gives a file to blocks: sends its bytes to this computer's daemon, which
 * keeps them for as long as a flow holds it, and returns the file a block
 * gives back.
 */
export async function blockFile(name: string, type: string, from: BlockFileSource): Promise<BlockFile> {
    if (!name.trim() || name.length > 255) throw new Error(`A file's name is 1 to 255 characters, not ${JSON.stringify(name)}`);
    if (!isMediaType(type)) throw new Error(`${name}: a file's media type is written as image/png, not ${JSON.stringify(type)}`);
    const { base, token } = await getTransport().httpAccess();
    const body = await bodyOf(from);
    const response = await fetch(`${base}${BLOCK_FILES_PATH}?${new URLSearchParams({ name, type })}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
        body,
        // a stream is sent as it is read, never gathered first
        ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
    } as RequestInit);
    if (!response.ok) throw await refusal(response, `Keeping ${name}`);
    const file: unknown = await response.json();
    if (!isBlockFile(file)) throw new Error(`The daemon answered keeping ${name} with something that isn't a file`);
    return file;
}

/** A file a block was given, as a stream of its bytes. */
export async function blockFileStream(file: BlockFile, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    if (!isBlockFile(file)) throw new Error("That isn't a file a block gave");
    const { base, token } = await getTransport().httpAccess();
    const response = await fetch(`${base}${BLOCK_FILES_PATH}/${encodeURIComponent(file.computer)}/${file.ref}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
    });
    if (!response.ok) throw await refusal(response, `Reading ${file.name}`);
    if (!response.body) throw new Error(`The daemon answered ${file.name} without its bytes`);
    return response.body;
}

/**
 * Writes a file a block was given to `target` on this computer, replacing
 * what was there only once all of it arrived. Its folder must be there.
 */
export async function writeBlockFile(file: BlockFile, target: string): Promise<void> {
    const fs = await nodeBuiltin("fs");
    const stream = await nodeBuiltin("stream");
    // named as writeFileAtomic names its own (fs.ts), so a file list hides it while it lands
    const temp = `${target}.${[...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("")}.tmp`;
    try {
        const body = stream.Readable.fromWeb((await blockFileStream(file)) as unknown as Parameters<typeof stream.Readable.fromWeb>[0]);
        await stream.promises.pipeline(body, fs.createWriteStream(temp, { flags: "wx" }));
        const { size } = await fs.promises.stat(temp);
        if (size !== file.size) throw new Error(`${file.name} arrived with ${sizeText(size)} of its ${sizeText(file.size)}`);
        await fs.promises.rename(temp, target);
    } catch (err) {
        await fs.promises.rm(temp, { force: true });
        throw err;
    }
}

/**
 * The bytes of a file a block was given, for one small enough to hold in
 * memory: a bigger one than `most` is refused before it's read.
 */
export async function blockFileBytes(file: BlockFile, most: number): Promise<Uint8Array> {
    if (!isBlockFile(file)) throw new Error("That isn't a file a block gave");
    if (file.size > most) throw new Error(`${file.name} is ${sizeText(file.size)}, more than the ${sizeText(most)} this takes`);
    const reader = (await blockFileStream(file)).getReader();
    const bytes = new Uint8Array(file.size);
    let at = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (at + value.length > file.size) {
            await reader.cancel();
            throw new Error(`${file.name} holds more than its ${sizeText(file.size)}`);
        }
        bytes.set(value, at);
        at += value.length;
    }
    if (at !== file.size) throw new Error(`${file.name} arrived with ${sizeText(at)} of its ${sizeText(file.size)}`);
    return bytes;
}

/**
 * Lets go of files: each daemon that keeps one deletes it now instead of
 * when it would expire. Whoever was given a file may let go of it.
 */
export async function releaseBlockFiles(files: readonly BlockFile[]): Promise<void> {
    if (files.length === 0) return;
    const transport = getTransport();
    await transport.ensureConnected();
    // as many at once as one release names (the daemon's MAX_RELEASE)
    for (let at = 0; at < files.length; at += RELEASE_AT_ONCE) {
        await transport.call("blocks:file-release", { files: files.slice(at, at + RELEASE_AT_ONCE).map(({ ref, computer }) => ({ ref, computer })) });
    }
}
