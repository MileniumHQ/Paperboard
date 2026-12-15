// Pictures on pages: each one a file the owner chose, which the page copied
// into the panel's files as images/<name>. A page reads one back in pieces.
// One that no page shows any more is deleted when the service starts, never
// while it runs: a picture just chosen isn't in a saved document yet.
import fs from "node:fs";
import path from "node:path";
import { files } from "@mileniumhq/paperapi";
import { t } from "../lang";
import { IMAGE_PIECE_BYTES, IMAGES, isImageName, PANEL_ID, type PageDocument, type PageNode } from "../lib/contract";

async function fileOf(name: string) {
    if (!isImageName(name)) throw new Error(t("service.image"));
    return path.join(await files.getPath(IMAGES, PANEL_ID), name);
}

/** The piece of picture `name` at `offset`. */
export async function readImage(name: string, offset: number): Promise<{ data: string; size: number }> {
    const full = await fileOf(name);
    const handle = await fs.promises.open(full, "r");
    try {
        const { size } = await handle.stat();
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > size) throw new Error(t("service.image"));
        const data = Buffer.alloc(Math.min(IMAGE_PIECE_BYTES, size - offset));
        const { bytesRead } = await handle.read(data, 0, data.length, offset);
        return { data: data.subarray(0, bytesRead).toString("base64"), size };
    } finally {
        await handle.close();
    }
}

/** The pictures these documents show. */
function shown(documents: Iterable<PageDocument>): Set<string> {
    const names = new Set<string>();
    const visit = (node: PageNode) => {
        if (node.type === "image" && typeof node.props.image === "string") names.add(node.props.image);
        node.children?.forEach(visit);
    };
    for (const document of documents) visit(document.root);
    return names;
}

/** Deletes the pictures no document shows. */
export async function sweepImages(documents: Iterable<PageDocument>): Promise<void> {
    if (!(await files.exists(IMAGES, PANEL_ID))) return;
    const keep = shown(documents);
    for (const { name } of await files.list(IMAGES, PANEL_ID)) {
        if (isImageName(name) && !keep.has(name)) await files.delete(`${IMAGES}/${name}`, PANEL_ID);
    }
}
