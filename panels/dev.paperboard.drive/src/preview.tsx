// A file looked at over the page, with its details beside it: Space or Enter
// opens it, Space closes it again, and arrows walk the files beside it while
// it's open.
import { createSignal, onCleanup, Show } from "solid-js";
import { formatBytes, PaperButton, PaperIcon, PaperPreviewModal, paperFileViewKind, previewKind, previewMediaType, type PaperPreviewDetail, type PaperPreviewKind } from "@mileniumhq/paperui";
import { t } from "./lang";
import { isHeifName, type DriveEntry } from "./lib/contract";
import { PREVIEW_MAX_BYTES, type DriveFiles } from "./lib/files";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

/** What reads an entry's bytes. With `tile`, its computer draws the photos a browser can't, and `hold` gives them drawn. */
export type Reads = Pick<DriveFiles, "hold"> & Partial<Pick<DriveFiles, "tile">>;

/** How a file is shown, read this way. */
export const kindOf = (name: string, files: Reads) => (files.tile && isHeifName(name) ? "image" : previewKind(name));

export interface PreviewOptions {
    /** an arrow under the open preview: the view chooses the next file */
    step: (delta: 1 | -1) => void;
    /** it closed: the view has the keyboard again */
    closed: () => void;
    onDownload?: (entry: DriveEntry) => void;
    /** the view went, and took the preview along */
    onDispose?: () => void;
}

/** What the preview says about a file; `where` is the folder it's in, when the view knows. */
function detailsOf(entry: DriveEntry, where: string | undefined, more: readonly PaperPreviewDetail[]): PaperPreviewDetail[] {
    const details: PaperPreviewDetail[] = [
        { label: t("preview.kind"), value: paperFileViewKind(entry).label },
        { label: t("preview.size"), value: formatBytes(entry.size) },
        { label: t("preview.modified"), value: new Date(entry.modified).toLocaleString(currentLanguage(), { dateStyle: "medium", timeStyle: "short" }) },
        ...more,
    ];
    if (where !== undefined) details.push({ label: t("preview.where"), value: where });
    return details;
}

export function createPreview(options: PreviewOptions) {
    type Look = { entry: DriveEntry; kind: PaperPreviewKind | null; where?: string; more: readonly PaperPreviewDetail[]; src?: string; error?: string };
    const [look, setLook] = createSignal<Look | null>(null);
    let token = 0;
    let release = () => {};
    async function open(entry: DriveEntry, files: Reads, where?: string, more: readonly PaperPreviewDetail[] = []) {
        const mine = ++token;
        release();
        release = () => {};
        // a file this big is a card with Download: reading it whole would fill the page's memory
        const kind = entry.size > PREVIEW_MAX_BYTES ? null : kindOf(entry.name, files);
        const shown = { entry, kind, where, more };
        setLook(shown);
        if (!kind) return;
        const held = files.hold(entry);
        release = held.release;
        try {
            const src = await held.url;
            if (mine === token) setLook({ ...shown, src });
        } catch (err) {
            if (mine === token) setLook({ ...shown, error: t("preview.readFailed", { name: entry.name, error: err instanceof Error ? err.message : String(err) }) });
        }
    }
    // a closed preview still shows its file while it fades: that file is let go once it has left
    let releaseLeaving = () => {};
    const close = () => {
        token++;
        releaseLeaving();
        releaseLeaving = release;
        release = () => {};
        setLook(null);
        options.closed();
    };
    onCleanup(() => {
        release();
        releaseLeaving();
        options.onDispose?.();
    });
    return {
        open: (entry: DriveEntry, files: Reads, where?: string, more?: readonly PaperPreviewDetail[]) => void open(entry, files, where, more),
        close,
        /** the entry that's open, if one is */
        entry: () => look()?.entry ?? null,
        Modal: () => (
            <PaperPreviewModal
                open={look() !== null}
                name={look()?.entry.name ?? ""}
                src={look()?.src}
                type={look() ? previewMediaType(look()!.entry.name) : undefined}
                kind={look()?.kind ?? null}
                size={look()?.entry.size}
                error={look()?.error}
                details={look() ? detailsOf(look()!.entry, look()!.where, look()!.more) : undefined}
                onClose={close}
                onStep={options.step}
                onExited={() => {
                    releaseLeaving();
                    releaseLeaving = () => {};
                }}
                actions={
                    <Show when={options.onDownload}>
                        {(download) => (
                            <PaperButton size="small" onClick={() => look() && download()(look()!.entry)}>
                                <PaperIcon zeroHeight>download</PaperIcon>
                                {t("common.download")}
                            </PaperButton>
                        )}
                    </Show>
                }
            />
        ),
    };
}
