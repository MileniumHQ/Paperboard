import { previewExtension } from "../kinds";

/** Where a picture is drawn from, and whether it's an SVG, drawn at any size. */
export interface Picture {
    src: string;
    svg: boolean;
}

/** Whether a picture has to be read before it's known how to draw it: see readPicture. */
export const needsReading = (src: string, name: string): boolean => src.startsWith("blob:") && previewExtension(name) === "svg";

/**
 * How to draw a picture. A host keeps an SVG's bytes untyped,
 * so a page opened at their blob: address can't run its scripts, and a
 * browser never guesses that untyped bytes are an SVG. They're drawn from a
 * data: address instead, which no page can be opened at.
 */
export async function readPicture(src: string, name: string, signal: AbortSignal): Promise<Picture> {
    if (!needsReading(src, name)) return { src, svg: previewExtension(name) === "svg" };
    const blob = await (await fetch(src, { signal })).blob();
    // a typed one draws as it is, another picture under an .svg name too
    if (blob.type.startsWith("image/")) return { src, svg: blob.type === "image/svg+xml" };
    const address = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob.slice(0, blob.size, "image/svg+xml"));
    });
    signal.throwIfAborted();
    return { src: address, svg: true };
}
