// The page's side of pictures (service/images.ts): choosing one copies it
// into the panel's files under a fresh name, and showing one reads it from
// the service in pieces into a blob URL. A name never changes what it holds,
// so the URL is kept by name, and a picture on screen holds its own.
import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { createBlobUrlCache, files, readInPieces } from "@mileniumhq/paperapi";
import { showError } from "@mileniumhq/paperui";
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

/**
 * Holds picture `name` as a blob URL while a view shows it, releasing the hold
 * when `name` changes or the view goes away.
 */
export function useImageUrl(name: Accessor<string | undefined>): Accessor<string | undefined> {
    const [url, setUrl] = createSignal<string>();
    createEffect(
        on(name, (current) => {
            setUrl(undefined);
            if (!current) return;
            let active = true;
            const image = holdImage(current);
            onCleanup(() => {
                active = false;
                image.release();
            });
            image.url.then(
                (resolved) => active && setUrl(resolved),
                (err: unknown) => active && showError(t("images.failed"), err),
            );
        }),
    );
    return url;
}
