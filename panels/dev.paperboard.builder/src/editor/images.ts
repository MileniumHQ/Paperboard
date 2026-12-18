// The page's side of pictures (service/images.ts): choosing or dropping one
// copies it into the panel's files on the open site's computer under a fresh
// name, and showing one reads it from that computer's service in pieces into
// a blob URL. A name never changes what it holds, so the URL is kept by
// computer and name, and a picture on screen holds its own.
import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { createBlobUrlCache, onComputer, readInPieces, sendInPieces } from "@mileniumhq/paperapi";
import { showError } from "@mileniumhq/paperui";
import { IMAGE_BYTES, IMAGE_PIECE_BYTES, IMAGES, PANEL_ID } from "../lib/contract";
import { t } from "../lang";
import { useSite, type OpenSite } from "./client";

/** What the picker offers: pictures a page can show, and no SVG, which can carry script. */
const EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "avif"];
/** The same pictures by media type, for a dropped file. */
const TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

/** Whether a dropped file is a picture a page can show (its size aside: see keepImage). */
export const isPicture = (file: File): boolean => TYPES.has(file.type) && file.size > 0;

/** Refuses a picture over IMAGE_BYTES, saying so. */
function checkSize(bytes: number): void {
    if (bytes > IMAGE_BYTES) throw new Error(t("images.tooBig", { size: IMAGE_BYTES / 1024 / 1024 }));
}

const urls = createBlobUrlCache({ files: 32, bytes: 96 * 1024 * 1024 });

/** Asks the owner for a picture and keeps a copy on the site's computer; its name, or undefined when they canceled. Refuses one over IMAGE_BYTES. */
export async function pickImage(site: OpenSite): Promise<string | undefined> {
    const name = crypto.randomUUID();
    const { files } = onComputer(site.computer);
    const result = await files.importFile(`${IMAGES}/${name}`, PANEL_ID, { filters: [{ name: t("images.kind"), extensions: EXTENSIONS }] });
    if (result.status !== "imported") return undefined;
    if (result.bytes > IMAGE_BYTES) {
        // the copy is only known to be too big once it is made: it goes again
        await files.delete(`${IMAGES}/${name}`, PANEL_ID);
        checkSize(result.bytes);
    }
    return name;
}

/** Keeps a copy of a dropped picture (see isPicture) on the site's computer; its name. Refuses one over IMAGE_BYTES. */
export async function keepImage(site: OpenSite, file: File): Promise<string> {
    const { calls } = site.service;
    checkSize(file.size);
    const name = crypto.randomUUID();
    await sendInPieces(file, {
        pieceBytes: IMAGE_PIECE_BYTES,
        begin: async () => ({
            put: (offset, data) => calls.putImage({ name, offset, data }),
            finish: () => calls.finishImage({ name }),
            cancel: () => calls.cancelImage({ name }),
        }),
    });
    return name;
}

/**
 * Picture `name` as a blob URL, alive until `release` is called: read once,
 * and shared with everything else showing it.
 */
export function holdImage(site: OpenSite, name: string): { url: Promise<string>; release: () => void } {
    const key = `${site.computer}/${name}`;
    const release = urls.hold(key);
    const url = urls.get(key, () => readInPieces({ name, piece: (offset) => site.service.calls.readImage({ name, offset }) }));
    return { url, release };
}

/**
 * Holds picture `name` as a blob URL while a view shows it, releasing the hold
 * when `name` changes or the view goes away.
 */
export function useImageUrl(name: Accessor<string | undefined>): Accessor<string | undefined> {
    const site = useSite();
    const [url, setUrl] = createSignal<string>();
    createEffect(
        on(name, (current) => {
            setUrl(undefined);
            if (!current) return;
            let active = true;
            const image = holdImage(site, current);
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

/** The side of the small copy a picture is averaged over: enough to weigh every part of it. */
const SAMPLE = 16;

/** A picture's average color, as #rrggbb. */
function averageOf(image: HTMLImageElement): string {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SAMPLE;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser can't draw pictures to measure them");
    context.drawImage(image, 0, 0, SAMPLE, SAMPLE);
    const { data } = context.getImageData(0, 0, SAMPLE, SAMPLE);
    const sum = [0, 0, 0];
    let weight = 0;
    for (let at = 0; at < data.length; at += 4) {
        const alpha = data[at + 3] / 255;
        for (let channel = 0; channel < 3; channel++) sum[channel] += data[at + channel] * alpha;
        weight += alpha;
    }
    if (weight === 0) throw new Error("The picture is see-through everywhere");
    return `#${sum.map((total) => Math.round(total / weight).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The average color of the picture at `url`, once it has loaded: what a
 * background picture's text is worked out against. Undefined until then.
 */
export function useAverageColor(url: Accessor<string | undefined>): Accessor<string | undefined> {
    const [color, setColor] = createSignal<string>();
    createEffect(
        on(url, (current) => {
            setColor(undefined);
            if (!current) return;
            let active = true;
            onCleanup(() => (active = false));
            const image = new Image();
            image.src = current;
            // averageOf throwing reaches the toast too
            image
                .decode()
                .then(() => active && setColor(averageOf(image)))
                .catch((err: unknown) => active && showError(t("images.failed"), err));
        }),
    );
    return color;
}
