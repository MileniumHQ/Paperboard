// A file looked at over the page: Space or Enter opens it, Space closes it
// again, and arrows walk the files beside it while it's open.
import { createSignal, onCleanup, Show } from "solid-js";
import { PaperButton, PaperIcon, PaperPreviewModal, previewKind, previewMediaType } from "@mileniumhq/paperui";
import type { DriveEntry } from "./lib/contract";
import { PREVIEW_MAX_BYTES, type DriveFiles } from "./lib/files";

/** What reads an entry's bytes. */
export type Reads = Pick<DriveFiles, "hold">;

export interface PreviewOptions {
    /** an arrow under the open preview: the view chooses the next file */
    step: (delta: 1 | -1) => void;
    /** it closed: the view has the keyboard again */
    closed: () => void;
    onDownload?: (entry: DriveEntry) => void;
}

export function createPreview(options: PreviewOptions) {
    type Look = { entry: DriveEntry; src?: string; error?: string; tooBig: boolean };
    const [look, setLook] = createSignal<Look | null>(null);
    let token = 0;
    let release = () => {};
    async function open(entry: DriveEntry, files: Reads) {
        const mine = ++token;
        release();
        release = () => {};
        const tooBig = entry.size > PREVIEW_MAX_BYTES;
        setLook({ entry, tooBig });
        // a file this big is a card with Download: reading it whole would fill the page's memory
        if (tooBig || !previewKind(entry.name)) return;
        const held = files.hold(entry);
        release = held.release;
        try {
            const src = await held.url;
            if (mine === token) setLook({ entry, src, tooBig });
        } catch (err) {
            if (mine === token) setLook({ entry, error: `“${entry.name}” couldn't be read: ${err instanceof Error ? err.message : String(err)}`, tooBig });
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
    });
    return {
        open: (entry: DriveEntry, files: Reads) => void open(entry, files),
        close,
        /** the entry that's open, if one is */
        entry: () => look()?.entry ?? null,
        Modal: () => (
            <PaperPreviewModal
                open={look() !== null}
                name={look()?.entry.name ?? ""}
                src={look()?.src}
                type={look() ? previewMediaType(look()!.entry.name) : undefined}
                kind={look()?.tooBig ? null : undefined}
                size={look()?.entry.size}
                error={look()?.error}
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
                                Download
                            </PaperButton>
                        )}
                    </Show>
                }
            />
        ),
    };
}
