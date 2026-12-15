// The page's side of pictures (service/images.ts): choosing one copies it
// into the panel's files under a fresh name, and showing one reads it from
// the service in pieces into a blob URL. A name never changes what it holds,
// so the URL is kept by name, and a picture on screen holds its own.
import { createBlobUrlCache, files, readInPieces } from "@mileniumhq/paperapi";
import { IMAGES, PANEL_ID } from "../lib/contract";
import { t } from "../lang";
import { builder } from "./client";

/** What the picker offers: pictures a page can show, and no SVG, which can carry script. */
const EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "avif"];

const urls = createBlobUrlCache({ files: 32, bytes: 96 * 1024 * 1024 });

/** Asks the owner for a picture and keeps a copy; its name, or undefined when they canceled. */
export async function pickImage(): Promise<string | undefined> {
    const name = crypto.randomUUID();
    const result = await files.importFile(`${IMAGES}/${name}`, PANEL_ID, { filters: [{ name: t("images.kind"), extensions: EXTENSIONS }] });
    return result.status === "imported" ? name : undefined;
}

/**
 * Picture `name` as a blob URL, alive until `release` is called: read once,
 * and shared with everything else showing it.
 */
export function holdImage(name: string): { url: Promise<string>; release: () => void } {
    const release = urls.hold(name);
    const url = urls.get(name, () => readInPieces({ name, piece: (offset) => builder.calls.readImage({ name, offset }) }));
    return { url, release };
}
