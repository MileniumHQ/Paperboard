// Direct panel publishing, authenticated as the operator through wrangler.
//
// There is no worker publish route and no registry key: a panel is written
// by the same Cloudflare session that writes package records. Trust is
// unchanged — the operator hashes the archive it uploads, stores the
// publisher's offline release signature, and clients verify that signature
// against the key they ship with. What is gone is the public HTTP endpoint
// and its long-lived shared secret.
//
// Writes go: R2 archive + icon + store media, then the `panel:<id>` KV
// record, then the `panels:index` projection. The operator is the sole
// writer, so the index is maintained by reading and upserting it (the
// worker's live mutators are gone); a missing/unreadable index refuses the
// publish rather than writing a partial projection. A batch reads the index
// once and writes it once at the end: KV reads are eventually consistent, so
// reading it again after each panel could miss the panel just written and
// drop it off the store.
//
// Unlisting takes a panel off the store (out of `panels:index`) and leaves
// its record and archive: installs that have it keep it, and stop getting
// updates. Publishing it again lists it again.
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";
import { validatePanelLanguages } from "@mileniumhq/paperapi/panelLanguages";
import { validateWidgetDeclarations } from "@mileniumhq/paperapi/widgetManifest";
import {
    iconKey,
    isValidPanelVersion,
    storeMediaPrefix,
    PANEL_KEY_PREFIX,
    PANELS_INDEX_KEY,
    type PanelRecord,
} from "../../src/panels";
import {
    parseStoreManifest,
    storeImageExtension,
    storeScreenshotField,
    STORE_IMAGE_TYPES,
    STORE_MAX_ABOUT_BYTES,
    STORE_MAX_SCREENSHOT_BYTES,
    type StoreLanguage,
    type StoreListing,
    type StoreScreenshot,
    type StoreTranslation,
} from "@mileniumhq/paperapi/internal";
import { kvGetArgs, kvListArgs, kvPut, ORIGAMI_DIR, runCommand, withTempFile, type CommandRunner } from "./wrangler";

export const PANELS_BUCKET = "paperboard-boards";
export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
export const MAX_ICON_BYTES = 1 * 1024 * 1024;

const ICON_CONTENT_TYPES: Record<string, string> = {
    png: "image/png",
    svg: "image/svg+xml",
    webp: "image/webp",
};

export class PanelPublishError extends Error {}

export function r2PutArgs(
    key: string,
    file: string,
    contentType: string,
    cacheControl?: string,
): string[] {
    const args = [
        "wrangler",
        "r2",
        "object",
        "put",
        `${PANELS_BUCKET}/${key}`,
        "--file",
        file,
        "--content-type",
        contentType,
        "--remote",
    ];
    if (cacheControl) args.push("--cache-control", cacheControl);
    return args;
}

// The registry store the publisher writes through. One interface, two
// implementations: wrangler in production, in-memory in tests. The publish
// logic is identical either way.
export interface PanelStorage {
    getJson<T>(key: string): Promise<T | null>;
    putJson(key: string, value: unknown): Promise<void>;
    putObject(
        key: string,
        bytes: Uint8Array,
        contentType: string,
        cacheControl?: string,
    ): Promise<void>;
}

export function createWranglerStorage(run: CommandRunner = runCommand): PanelStorage {
    return {
        async getJson<T>(key: string): Promise<T | null> {
            // list-then-get, exactly like the binary publisher: a missing
            // key is a legitimate null, an unreadable one must throw rather
            // than read as "nothing there". Never trust `kv key get`'s exit
            // code to tell them apart.
            const listed = (await run("bunx", kvListArgs(key), ORIGAMI_DIR)).stdout.trim();
            if (!listed || listed === "[]") return null;
            let names: { name: string }[];
            try {
                names = JSON.parse(listed);
            } catch {
                throw new PanelPublishError(`could not parse KV key list for ${key}`);
            }
            if (!Array.isArray(names) || !names.some((k) => k?.name === key)) return null;
            const raw = (await run("bunx", kvGetArgs(key), ORIGAMI_DIR)).stdout;
            try {
                return JSON.parse(raw) as T;
            } catch {
                throw new PanelPublishError(
                    `KV value ${key} is not valid JSON; refusing to overwrite it`,
                );
            }
        },
        async putJson(key: string, value: unknown): Promise<void> {
            await kvPut(run, key, JSON.stringify(value));
        },
        async putObject(
            key: string,
            bytes: Uint8Array,
            contentType: string,
            cacheControl?: string,
        ): Promise<void> {
            await withTempFile(bytes, (file) =>
                run("bunx", r2PutArgs(key, file, contentType, cacheControl), ORIGAMI_DIR),
            );
        },
    };
}

export interface StoreUpload {
    about?: string;
    /** each translation's about text, by language */
    abouts?: Partial<Record<StoreLanguage, string>>;
    /** raw screenshot parts, keyed by `storeScreenshotField(index, theme, language)` */
    files: Map<string, Uint8Array>;
}

export interface PanelUpload {
    id: string;
    name: string;
    version: string;
    description?: string;
    author?: string;
    homepage?: string;
    /** offline release-key signature over (id, version, sha256) */
    signature: string;
    manifest?: Record<string, unknown>;
    icon?: { name: string; bytes: Uint8Array };
    store?: StoreUpload;
    archive: Uint8Array;
}

export interface PublishContext {
    storage: PanelStorage;
    /** canonical public origin baked into record URLs */
    origin: string;
}

function sha256Hex(bytes: Uint8Array): Promise<string> {
    return crypto.subtle.digest("SHA-256", new Uint8Array(bytes)).then((buf) =>
        Array.from(new Uint8Array(buf))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join(""),
    );
}

function iconExtension(name: string): string | null {
    return name.endsWith(".svg")
        ? "svg"
        : name.endsWith(".webp")
          ? "webp"
          : name.endsWith(".png")
            ? "png"
            : null;
}

function assertInput(upload: PanelUpload): string | null {
    if (!upload.id || !upload.name || !upload.version) {
        return "metadata must include 'id', 'name', and 'version'";
    }
    if (!isPanelId(upload.id)) {
        return "invalid panel id: use a lowercase dotted identifier, at most 128 characters; library, settings and landing are reserved";
    }
    if (!isValidPanelVersion(upload.version)) {
        return "invalid panel version: use 1-64 characters of [a-zA-Z0-9._+-]";
    }
    if (
        typeof upload.signature !== "string" ||
        !/^[A-Za-z0-9+/]{40,200}={0,2}$/.test(upload.signature)
    ) {
        return "the upload must carry the release signature (sign with the Paperboard release key)";
    }
    if (upload.manifest?.id !== undefined && upload.manifest.id !== upload.id) {
        return "manifest id must match the published panel id";
    }
    if (upload.manifest?.unlisted !== undefined && typeof upload.manifest.unlisted !== "boolean") {
        return "manifest unlisted must be true or false";
    }
    // the library shows the name and description in the app's language from these
    try {
        validatePanelLanguages(upload.manifest?.languages, validateWidgetDeclarations(upload.manifest?.widgets));
    } catch (err) {
        return `manifest ${errorMessage(err)}`;
    }
    if (upload.icon && !iconExtension(upload.icon.name)) {
        return `unsupported icon extension: '${upload.icon.name}' must be .png, .svg, or .webp`;
    }
    if (upload.icon && upload.icon.bytes.byteLength > MAX_ICON_BYTES) {
        return `icon exceeds the ${MAX_ICON_BYTES}-byte cap`;
    }
    if (upload.archive.byteLength > MAX_ARCHIVE_BYTES) {
        return `archive exceeds the ${MAX_ARCHIVE_BYTES}-byte cap`;
    }
    return null;
}

interface ScreenshotMedia {
    alt?: string;
    files: { theme: "light" | "dark"; ext: string; bytes: Uint8Array }[];
}

interface StoreMedia {
    listing: Omit<StoreListing, "screenshots" | "languages">;
    screenshots: ScreenshotMedia[];
    languages: Partial<Record<StoreLanguage, { words: Omit<StoreTranslation, "screenshots">; screenshots?: ScreenshotMedia[] }>>;
}

function checkedAbout(declared: string, text: string | undefined): string {
    if (typeof text !== "string" || !text.trim()) {
        throw new PanelPublishError(`about names ${declared} but the upload has no about text`);
    }
    if (new TextEncoder().encode(text).byteLength > STORE_MAX_ABOUT_BYTES) {
        throw new PanelPublishError(`${declared} exceeds the ${STORE_MAX_ABOUT_BYTES}-byte cap`);
    }
    return text;
}

function checkedScreenshots(upload: PanelUpload, shots: StoreScreenshot[], language?: StoreLanguage): ScreenshotMedia[] {
    return shots.map((shot, index) => {
        const files: ScreenshotMedia["files"] = [];
        for (const theme of ["light", "dark"] as const) {
            const declared = shot[theme];
            if (!declared) continue;
            const field = storeScreenshotField(index, theme, language);
            const bytes = upload.store?.files.get(field);
            if (!bytes) {
                throw new PanelPublishError(`screenshot ${declared} is missing from the upload (${field})`);
            }
            if (bytes.byteLength > STORE_MAX_SCREENSHOT_BYTES) {
                throw new PanelPublishError(`screenshot ${declared} exceeds the ${STORE_MAX_SCREENSHOT_BYTES}-byte cap`);
            }
            files.push({ theme, ext: storeImageExtension(declared)!, bytes });
        }
        return { ...(shot.alt ? { alt: shot.alt } : {}), files };
    });
}

// Validates the whole listing before any bytes are written: a malformed
// listing must not leave a half-published release.
function readStoreUpload(upload: PanelUpload): StoreMedia | null {
    const manifest = parseStoreManifest(upload.manifest?.store);
    if (!manifest) return null;

    const languages: StoreMedia["languages"] = {};
    for (const [language, translation] of Object.entries(manifest.languages) as [StoreLanguage, StoreTranslation][]) {
        const { about, screenshots, ...words } = translation;
        languages[language] = {
            words: { ...words, ...(about ? { about: checkedAbout(about, upload.store?.abouts?.[language]) } : {}) },
            ...(screenshots ? { screenshots: checkedScreenshots(upload, screenshots, language) } : {}),
        };
    }

    return {
        listing: {
            ...(manifest.about ? { about: checkedAbout(manifest.about, upload.store?.about) } : {}),
            services: manifest.services,
            credits: manifest.credits,
            requirements: manifest.requirements,
        },
        screenshots: checkedScreenshots(upload, manifest.screenshots),
        languages,
    };
}

// The record names this release's icon, so a new extension or no icon at
// all replaces the old one instead of leaving it served.
async function uploadIcon(upload: PanelUpload, ctx: PublishContext): Promise<Pick<PanelRecord, "iconKey" | "iconUrl">> {
    if (!upload.icon) return {};
    const ext = iconExtension(upload.icon.name)!;
    const key = iconKey(upload.id, upload.version, ext);
    // content type derived from the extension, never the uploader's
    await ctx.storage.putObject(key, upload.icon.bytes, ICON_CONTENT_TYPES[ext]!, "public, max-age=31536000, immutable");
    // the version in the URL: the icon route is cached for a day, and a new
    // release's icon must not wait that out
    return { iconKey: key, iconUrl: `${ctx.origin}/panel/${upload.id}/icon?v=${encodeURIComponent(upload.version)}` };
}

// Media keys are per version: a republish never overwrites bytes an older
// record still references. Returns the listing with the registry's URLs.
async function uploadStoreMedia(upload: PanelUpload, media: StoreMedia, ctx: PublishContext): Promise<StoreListing> {
    const languages: NonNullable<StoreListing["languages"]> = {};
    for (const [language, translation] of Object.entries(media.languages) as [StoreLanguage, StoreMedia["languages"][StoreLanguage] & {}][]) {
        languages[language] = {
            ...translation.words,
            ...(translation.screenshots ? { screenshots: await uploadScreenshots(upload, translation.screenshots, ctx, language) } : {}),
        };
    }
    return {
        ...media.listing,
        screenshots: await uploadScreenshots(upload, media.screenshots, ctx),
        ...(Object.keys(languages).length ? { languages } : {}),
    };
}

async function uploadScreenshots(upload: PanelUpload, shots: ScreenshotMedia[], ctx: PublishContext, language?: StoreLanguage): Promise<StoreScreenshot[]> {
    const screenshots: StoreScreenshot[] = [];
    for (const [index, shot] of shots.entries()) {
        const urls: Partial<Record<"light" | "dark", string>> = {};
        for (const file of shot.files) {
            const name = `${language ? `${language}-` : ""}${index}-${file.theme}.${file.ext}`;
            await ctx.storage.putObject(
                `${storeMediaPrefix(upload.id)}${upload.version}/${name}`,
                file.bytes,
                STORE_IMAGE_TYPES[file.ext]!,
                "public, max-age=31536000, immutable",
            );
            urls[file.theme] = `${ctx.origin}/panel/${upload.id}/media/${upload.version}/${name}`;
        }
        screenshots.push({
            light: urls.light!,
            ...(urls.dark ? { dark: urls.dark } : {}),
            ...(shot.alt ? { alt: shot.alt } : {}),
        });
    }
    return screenshots;
}

async function readIndex(storage: PanelStorage): Promise<Record<string, PanelRecord>> {
    const index = await storage.getJson<Record<string, PanelRecord>>(PANELS_INDEX_KEY);
    if (!index || typeof index !== "object" || Array.isArray(index)) {
        throw new PanelPublishError("panels:index is missing or unreadable; refusing to write a partial index");
    }
    return index;
}

// Writes the index for the part of a batch done before `failure`; a failed
// write names both, so neither is lost.
async function writeIndexAfter(storage: PanelStorage, index: Record<string, PanelRecord>, failure: unknown): Promise<void> {
    try {
        await storage.putJson(PANELS_INDEX_KEY, index);
    } catch (indexErr) {
        throw new PanelPublishError(
            `${errorMessage(failure)}; the store index for the panels done before it couldn't be written either: ${errorMessage(indexErr)}`,
        );
    }
}

interface CheckedUpload {
    upload: PanelUpload;
    existing: PanelRecord | null;
    storeMedia: StoreMedia | null;
}

// Everything that can refuse an upload without writing: a batch with one bad
// panel writes nothing at all.
async function checkUpload(upload: PanelUpload, storage: PanelStorage): Promise<CheckedUpload> {
    const defect = assertInput(upload);
    if (defect) throw new PanelPublishError(defect);
    // a version names fixed bytes: a live record with this version refuses
    // the publish. The read is strict — an unreadable record refuses rather
    // than being overwritten.
    const existing = await storage.getJson<PanelRecord>(`${PANEL_KEY_PREFIX}${upload.id}`);
    if (existing && existing.version === upload.version) {
        throw new PanelPublishError(
            `panel ${upload.id} version ${upload.version} is already published; bump the version to publish again`,
        );
    }
    return { upload, existing, storeMedia: readStoreUpload(upload) };
}

// Panel bytes and media land first: the record (and index) only ever
// reference objects that already exist.
async function writePanel({ upload, existing, storeMedia }: CheckedUpload, ctx: PublishContext): Promise<PanelRecord> {
    const { storage } = ctx;
    const sha256 = await sha256Hex(upload.archive);
    const sizeBytes = upload.archive.byteLength;
    const archiveKey = `panels/${upload.id}/${upload.id}-${upload.version}.tar.gz`;
    await storage.putObject(archiveKey, upload.archive, "application/gzip");

    const icon = await uploadIcon(upload, ctx);
    const store = storeMedia ? await uploadStoreMedia(upload, storeMedia, ctx) : undefined;

    const record: PanelRecord = {
        id: upload.id,
        name: upload.name,
        version: upload.version,
        description: upload.description,
        ...icon,
        archiveKey,
        sha256,
        signature: upload.signature,
        sizeBytes,
        downloadUrl: `${ctx.origin}/panel/${upload.id}/download`,
        updatedAt: new Date().toISOString(),
        ...(upload.author ? { author: upload.author } : {}),
        ...(upload.homepage ? { homepage: upload.homepage } : {}),
        ...(store ? { store } : {}),
        ...(upload.manifest && typeof upload.manifest === "object"
            ? { manifest: upload.manifest }
            : {}),
        // "unlisted": true in the manifest keeps the panel off the store; the
        // record still carries each release to the installs that have it
        ...(upload.manifest?.unlisted === true
            ? { unlistedAt: existing?.unlistedAt ?? new Date().toISOString() }
            : {}),
    };
    await storage.putJson(`${PANEL_KEY_PREFIX}${record.id}`, record);
    return record;
}

/**
 * Publishes panels and returns their stored records, in order. Throws
 * `PanelPublishError` on any validation, version or I/O failure.
 *
 * Every upload is checked, and the index read, before anything is written,
 * so a refused upload refuses the whole batch untouched. KV has no
 * transactions, so the guarantee after that is an order: each panel's bytes,
 * then its `panel:<id>` record, then one `panels:index` write for the whole
 * batch. A panel that fails while writing leaves the panels before it
 * published and listed, and itself as it was (bytes may be orphaned in R2,
 * never referenced). A failure writing the index leaves the new records
 * live (`/panel/:id.json` and downloads serve them) while the store still
 * lists the old releases; the same versions are then refused as already
 * published, so the repair is publishing the next versions, which rewrite both.
 */
export async function publishPanels(
    uploads: PanelUpload[],
    ctx: PublishContext,
    onPublished?: (record: PanelRecord) => void,
): Promise<PanelRecord[]> {
    const { storage } = ctx;
    const ids = new Set<string>();
    for (const upload of uploads) {
        if (ids.has(upload.id)) throw new PanelPublishError(`panel ${upload.id} is in the batch twice`);
        ids.add(upload.id);
    }
    const checked: CheckedUpload[] = [];
    for (const upload of uploads) checked.push(await checkUpload(upload, storage));
    const index = await readIndex(storage);

    const records: PanelRecord[] = [];
    try {
        for (const one of checked) {
            const record = await writePanel(one, ctx);
            if (record.unlistedAt) delete index[record.id];
            else index[record.id] = record;
            records.push(record);
            onPublished?.(record);
        }
    } catch (err) {
        // the panels published before a failure still reach the store
        if (records.length) await writeIndexAfter(storage, index, err);
        throw err;
    }
    await storage.putJson(PANELS_INDEX_KEY, index);
    return records;
}

/**
 * Take panels off the store. Their records are marked and kept, their archives stay, and only the index loses them,
 * in one write at the end. Refuses the whole batch, writing nothing, when an id has no record or isn't on the store.
 */
export async function unlistPanels(ids: string[], ctx: { storage: PanelStorage }): Promise<PanelRecord[]> {
    const { storage } = ctx;
    const records: PanelRecord[] = [];
    for (const id of new Set(ids)) {
        if (!isPanelId(id)) throw new PanelPublishError(`invalid panel id: ${JSON.stringify(id)}`);
        const record = await storage.getJson<PanelRecord>(`${PANEL_KEY_PREFIX}${id}`);
        if (!record) throw new PanelPublishError(`the registry has no panel ${id}`);
        records.push(record);
    }
    const index = await readIndex(storage);
    for (const { id } of records) {
        if (!(id in index)) throw new PanelPublishError(`${id} isn't on the store`);
    }
    const unlisted: PanelRecord[] = [];
    try {
        for (const record of records) {
            // the record first: an index rebuilt from the records leaves it out from here on
            const marked: PanelRecord = { ...record, unlistedAt: new Date().toISOString() };
            await storage.putJson(`${PANEL_KEY_PREFIX}${record.id}`, marked);
            delete index[record.id];
            unlisted.push(marked);
        }
    } catch (err) {
        if (unlisted.length) await writeIndexAfter(storage, index, err);
        throw err;
    }
    await storage.putJson(PANELS_INDEX_KEY, index);
    return unlisted;
}
