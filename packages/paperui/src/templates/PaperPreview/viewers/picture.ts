import { previewExtension } from "../kinds";

/** Whether a picture has to be read before a browser draws it: see pictureAddress. */
export const isUntypedSvg = (src: string, name: string): boolean => src.startsWith("blob:") && previewExtension(name) === "svg";

/**
 * The address to draw a picture from. A host keeps an SVG's bytes untyped,
 * so a page opened at their blob: address can't run its scripts, and a
 * browser never guesses that untyped bytes are an SVG. They're drawn from a
 * data: address instead, which no page can be opened at.
 */
export async function pictureAddress(src: string, name: string, signal: AbortSignal): Promise<string> {
    if (!isUntypedSvg(src, name)) return src;
    const blob = await (await fetch(src, { signal })).blob();
    // another picture under an .svg name draws by its own type
    if (blob.type.startsWith("image/")) return src;
    const address = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob.slice(0, blob.size, "image/svg+xml"));
    });
    signal.throwIfAborted();
    return address;
}
