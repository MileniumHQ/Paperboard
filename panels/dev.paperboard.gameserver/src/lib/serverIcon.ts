// The server list icon, over the panel's bridge. The page decodes and scales
// the picked image, since the browser reads every format people have
// (PNG, JPEG, WebP, GIF); the service checks the result and writes it.
import { SERVER_ICON_SIZE } from "../core/serverIcon";
import type { ServerCalls } from "./api";
import { t } from "../lang";

/**
 * The picked image as the game wants it: the centre square, at 64×64. A
 * smaller image (pixel art) is enlarged without smoothing so it stays crisp.
 */
async function scaleToServerIcon(file: File): Promise<string> {
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(file);
    } catch {
        throw new Error(t("lib.serverIcon.unreadable", { name: file.name }));
    }
    try {
        const side = Math.min(bitmap.width, bitmap.height);
        const canvas = document.createElement("canvas");
        canvas.width = SERVER_ICON_SIZE;
        canvas.height = SERVER_ICON_SIZE;
        const context = canvas.getContext("2d");
        if (!context) throw new Error(t("lib.serverIcon.noCanvas"));
        context.imageSmoothingEnabled = side > SERVER_ICON_SIZE;
        context.imageSmoothingQuality = "high";
        context.drawImage(
            bitmap,
            (bitmap.width - side) / 2,
            (bitmap.height - side) / 2,
            side,
            side,
            0,
            0,
            SERVER_ICON_SIZE,
            SERVER_ICON_SIZE,
        );
        return canvas.toDataURL("image/png").slice("data:image/png;base64,".length);
    } finally {
        bitmap.close();
    }
}

/** replaces the icon with `file`; resolves with the new icon's data URL */
export async function setServerIconFromFile(calls: ServerCalls, file: File): Promise<string> {
    const png = await scaleToServerIcon(file);
    return calls.setServerIcon({ png });
}
