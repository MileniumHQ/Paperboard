// Outbound HTTP for remote backup stores. A request body is a buffer or a
// file streamed with its size; a 2xx response can stream to a file under a
// byte cap, anything else is buffered under a small cap for the error
// message. node:http(s) streams under both Node and Bun.
import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import type { ConnectionOptions } from "tls";
import { pipeline } from "stream/promises";
import { Readable, Transform } from "stream";
import { BACKUP_FILE_MAX_BYTES, backupTransferDeadlineMs, type FileSlice } from "./types";
import { PAPERBOARD_USER_AGENT } from "../core/userAgent";
import { t } from "../lang";

export interface HttpResult {
    status: number;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
}

export interface HttpRequestInit {
    method?: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
    /** stream this part of a file as the body; Content-Length is set from its size */
    bodyFile?: FileSlice;
    /** on a 2xx, stream the body here instead of buffering it */
    toFile?: string;
    /** cap for a toFile body */
    maxFileBytes?: number;
    /** cap for a buffered body */
    maxBytes?: number;
    /** the certificate a paired computer is held to */
    tls?: ConnectionOptions;
    /** idle socket timeout */
    timeoutMs?: number;
    /** hears the bodyFile bytes sent, or the toFile bytes received, so far */
    onProgress?: (done: number) => void;
    /** stops the request when it aborts */
    signal?: AbortSignal;
}

export class HttpStatusError extends Error {
    constructor(
        readonly status: number,
        readonly body: string,
        what: string,
    ) {
        super(body ? t("backups.http.failedSaid", { step: what, status: String(status), body: body.slice(0, 300) }) : t("backups.http.failed", { step: what, status: String(status) }));
    }
}

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

function isLoopback(host: string): boolean {
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
}

/** remote stores speak TLS; plain http is for loopback test servers only */
export function assertSecureUrl(raw: string, what: string): URL {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error(t("backups.http.notUrl", { address: what }));
    }
    if (url.protocol === "https:") return url;
    if (url.protocol === "http:" && isLoopback(url.hostname)) return url;
    throw new Error(t("backups.http.notHttps", { address: what }));
}

export async function httpRequest(rawUrl: string, init: HttpRequestInit = {}): Promise<HttpResult> {
    const url = new URL(rawUrl);
    const transport = url.protocol === "https:" ? https : http;
    const headers: Record<string, string> = { "User-Agent": PAPERBOARD_USER_AGENT, ...init.headers };
    if (init.bodyFile) headers["Content-Length"] = String(init.bodyFile.size);
    else if (init.body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(init.body));
    init.signal?.throwIfAborted();
    const controller = new AbortController();
    // the lifetime scales with what moves: the file sent, or at most the file received
    const fileCap = Math.min(init.maxFileBytes ?? BACKUP_FILE_MAX_BYTES, BACKUP_FILE_MAX_BYTES);
    const bytes = init.bodyFile?.size ?? (init.toFile ? fileCap : 0);
    const timer = setTimeout(() => controller.abort(new Error(t("backups.http.deadline"))), backupTransferDeadlineMs(bytes));
    const stop = () => controller.abort(init.signal!.reason);
    init.signal?.addEventListener("abort", stop, { once: true });
    let response: http.IncomingMessage | undefined;
    let upload: Readable | undefined;
    let download: Promise<void> | undefined;
    let created = false;
    let req: http.ClientRequest | undefined;
    try {
        return await new Promise<HttpResult>((resolve, reject) => {
            req = transport.request(url, { method: init.method ?? "GET", headers, agent: false, signal: controller.signal, ...init.tls }, (res) => {
                response = res;
                const status = res.statusCode ?? 0;
                if (init.toFile && status >= 200 && status < 300) {
                    const cap = fileCap;
                    const declared = Number(res.headers["content-length"]);
                    if (Number.isFinite(declared) && declared > cap) {
                        res.destroy();
                        reject(new Error(t("backups.downloadTooLarge", { max: cap })));
                        return;
                    }
                    let bytes = 0;
                    const counter = new Transform({
                        transform(chunk: Buffer, _enc, done) {
                            bytes += chunk.length;
                            if (bytes > cap) done(new Error(t("backups.downloadTooLarge", { max: cap })));
                            else {
                                init.onProgress?.(bytes);
                                done(null, chunk);
                            }
                        },
                    });
                    // Open before pipeline so cleanup knows whether this request
                    // created its file. A refusal never removes someone else's file.
                    let fd: number;
                    try { fd = fs.openSync(init.toFile, "wx", 0o600); }
                    catch (error) { res.destroy(); reject(error); return; }
                    created = true;
                    download = pipeline(res, counter, fs.createWriteStream(init.toFile, { fd, autoClose: true }), { signal: controller.signal });
                    download.then(() => resolve({ status, headers: res.headers, body: Buffer.alloc(0) }), reject);
                    return;
                }
                const cap = init.maxBytes ?? DEFAULT_MAX_BYTES;
                const chunks: Buffer[] = [];
                let size = 0;
                res.on("data", (chunk: Buffer) => {
                    size += chunk.length;
                    if (size > cap) { res.destroy(new Error(t("backups.http.responseTooLarge", { max: cap }))); return; }
                    chunks.push(chunk);
                });
                res.on("end", () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
                res.on("error", reject);
            });
            req.setTimeout(init.timeoutMs ?? 60_000, () => req!.destroy(new Error(t("backups.http.stoppedResponding", { host: url.host }))));
            req.on("error", reject);
            if (init.bodyFile) {
                upload = readSlice(init.bodyFile);
                let sent = 0;
                const counter = new Transform({
                    transform(chunk: Buffer, _enc, done) {
                        sent += chunk.length;
                        init.onProgress?.(sent);
                        done(null, chunk);
                    },
                });
                pipeline(upload, counter, req, { signal: controller.signal }).catch(reject);
            } else req.end(init.body);
        });
    } catch (caught) {
        let error = caught;
        req?.destroy();
        response?.destroy();
        upload?.destroy();
        // Observe stream closure before removing its partial output.
        if (download) await download.catch((streamError) => { error = controller.signal.aborted ? controller.signal.reason : streamError; });
        if (created && init.toFile) await fs.promises.rm(init.toFile, { force: true });
        throw controller.signal.aborted ? controller.signal.reason : error;
    } finally {
        clearTimeout(timer);
        init.signal?.removeEventListener("abort", stop);
    }
}

/** the result unchanged, throwing HttpStatusError outside 2xx */
export function expectOk(result: HttpResult, what: string): HttpResult {
    if (result.status < 200 || result.status >= 300) throw new HttpStatusError(result.status, result.body.toString("utf8"), what);
    return result;
}

/** the bytes of a slice; one of nothing has none */
export function readSlice({ path, start, size }: FileSlice): Readable {
    return size === 0 ? Readable.from([]) : fs.createReadStream(path, { start, end: start + size - 1 });
}
