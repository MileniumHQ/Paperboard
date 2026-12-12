// Backup files in an S3-compatible bucket (AWS S3, Cloudflare R2, MinIO,
// Backblaze B2), one object each under the location's prefix. Requests are
// signed with AWS Signature Version 4; an upload streams its file with an
// unsigned payload hash over TLS.
import * as crypto from "crypto";
import { assertSecureUrl, expectOk, httpRequest, type HttpRequestInit } from "./http";
import type { BackupStore, BytesProgress, FileSlice, StoredFile } from "./types";
import { t } from "../lang";

export interface S3Settings {
    /** https://s3.<region>.amazonaws.com, https://<account>.r2.cloudflarestorage.com */
    endpoint: string;
    region: string;
    bucket: string;
    /** key prefix, "" or ending in "/" */
    prefix: string;
    accessKeyId: string;
    /** bucket in the path instead of the host name (MinIO, most self-hosted) */
    pathStyle: boolean;
}

export interface S3Credentials {
    secretAccessKey: string;
}

const EMPTY_SHA256 = crypto.createHash("sha256").update("").digest("hex");
const LIST_PAGES_MAX = 50;

// RFC 3986 encoding, as SigV4 canonicalization requires
export function s3Encode(value: string, keepSlash = false): string {
    const encoded = encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return keepSlash ? encoded.replace(/%2F/g, "/") : encoded;
}

function hmac(key: Buffer | string, data: string): Buffer {
    return crypto.createHmac("sha256", key).update(data).digest();
}

/** AWS SigV4 Authorization header for a request whose headers are final */
export function signS3Request(input: {
    method: string;
    url: URL;
    headers: Record<string, string>;
    payloadHash: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
    amzDate: string;
}): string {
    const dateStamp = input.amzDate.slice(0, 8);
    const lowered: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.headers)) lowered[k.toLowerCase()] = v.trim().replace(/\s+/g, " ");
    const signedHeaders = Object.keys(lowered).sort();
    const canonicalQuery = [...input.url.searchParams.entries()]
        .map(([k, v]) => [s3Encode(k), s3Encode(v)])
        .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
        .map(([k, v]) => `${k}=${v}`)
        .join("&");
    const canonicalPath = input.url.pathname.split("/").map((segment) => s3Encode(decodeURIComponent(segment))).join("/");
    const canonicalRequest = [
        input.method,
        canonicalPath || "/",
        canonicalQuery,
        signedHeaders.map((h) => `${h}:${lowered[h]}\n`).join(""),
        signedHeaders.join(";"),
        input.payloadHash,
    ].join("\n");
    const scope = `${dateStamp}/${input.region}/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", input.amzDate, scope, crypto.createHash("sha256").update(canonicalRequest).digest("hex")].join("\n");
    const signingKey = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, dateStamp), input.region), "s3"), "aws4_request");
    const signature = crypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");
    return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders.join(";")}, Signature=${signature}`;
}

function amzNow(): string {
    return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function xmlValues(xml: string, tag: string): string[] {
    const out: string[] = [];
    const re = new RegExp(`<${tag}>([^<]*)</${tag}>`, "g");
    for (let m = re.exec(xml); m; m = re.exec(xml)) out.push(m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
    return out;
}

export function normalizeS3Prefix(prefix: string): string {
    const trimmed = prefix.replace(/^\/+/, "");
    return trimmed && !trimmed.endsWith("/") ? `${trimmed}/` : trimmed;
}

export class S3BackupStore implements BackupStore {
    private readonly endpoint: URL;
    private readonly prefix: string;

    constructor(
        private readonly settings: S3Settings,
        private readonly credentials: S3Credentials,
    ) {
        this.endpoint = assertSecureUrl(settings.endpoint, t("backups.addresses.s3Endpoint"));
        this.prefix = normalizeS3Prefix(settings.prefix);
    }

    private objectUrl(key: string, query: Record<string, string> = {}): URL {
        const base = new URL(this.endpoint.origin);
        const encodedKey = key ? s3Encode(key, true) : "";
        if (this.settings.pathStyle) base.pathname = `/${s3Encode(this.settings.bucket)}/${encodedKey}`;
        else {
            base.hostname = `${this.settings.bucket}.${this.endpoint.hostname}`;
            base.pathname = `/${encodedKey}`;
        }
        for (const [k, v] of Object.entries(query)) base.searchParams.set(k, v);
        return base;
    }

    private async send(method: string, url: URL, init: HttpRequestInit & { payloadHash?: string } = {}) {
        const amzDate = amzNow();
        const payloadHash = init.payloadHash ?? EMPTY_SHA256;
        const headers: Record<string, string> = {
            host: url.host,
            "x-amz-content-sha256": payloadHash,
            "x-amz-date": amzDate,
            ...init.headers,
        };
        headers.Authorization = signS3Request({
            method,
            url,
            headers,
            payloadHash,
            region: this.settings.region,
            accessKeyId: this.settings.accessKeyId,
            secretAccessKey: this.credentials.secretAccessKey,
            amzDate,
        });
        return httpRequest(url.toString(), { ...init, method, headers });
    }

    async list(prefix: string): Promise<StoredFile[]> {
        const out: StoredFile[] = [];
        let token: string | undefined;
        for (let page = 0; page < LIST_PAGES_MAX; page++) {
            const query: Record<string, string> = { "list-type": "2", prefix: `${this.prefix}${prefix}` };
            if (token) query["continuation-token"] = token;
            const res = expectOk(await this.send("GET", this.objectUrl("", query)), t("backups.steps.listBucket"));
            const xml = res.body.toString("utf8");
            const keys = xmlValues(xml, "Key");
            const sizes = xmlValues(xml, "Size");
            keys.forEach((key, i) => out.push({ name: key.slice(this.prefix.length), size: Number(sizes[i] ?? 0) }));
            if (xmlValues(xml, "IsTruncated")[0] !== "true") return out;
            token = xmlValues(xml, "NextContinuationToken")[0];
            if (!token) return out;
        }
        // pruning and usage from part of a listing would be wrong, so none is used
        throw new Error(prefix ? t("backups.cloud.bucketTooLongUnder", { max: LIST_PAGES_MAX, prefix }) : t("backups.cloud.bucketTooLong", { max: LIST_PAGES_MAX }));
    }

    async check(): Promise<void> {
        expectOk(await this.send("GET", this.objectUrl("", { "list-type": "2", prefix: this.prefix, "max-keys": "1" })), t("backups.steps.reachBucket"));
    }

    async available(): Promise<number | null> {
        return null;
    }

    async put(name: string, from: FileSlice, onProgress?: BytesProgress, signal?: AbortSignal): Promise<void> {
        expectOk(
            await this.send("PUT", this.objectUrl(`${this.prefix}${name}`), {
                payloadHash: "UNSIGNED-PAYLOAD",
                headers: { "content-type": "application/octet-stream" },
                bodyFile: from,
                timeoutMs: 120_000,
                onProgress,
                signal,
            }),
            t("backups.steps.uploadBucket"),
        );
    }

    async get(name: string, destPath: string, maxBytes: number, onProgress?: BytesProgress): Promise<void> {
        expectOk(
            await this.send("GET", this.objectUrl(`${this.prefix}${name}`), { toFile: destPath, maxFileBytes: maxBytes, timeoutMs: 120_000, onProgress }),
            t("backups.steps.downloadBucket"),
        );
    }

    async remove(name: string): Promise<void> {
        // S3 answers the same for a key that isn't there
        expectOk(await this.send("DELETE", this.objectUrl(`${this.prefix}${name}`)), t("backups.steps.deleteBucket"));
    }
}
