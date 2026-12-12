// What a place's browser keeps while another place is shown: the folder it's
// in, what's chosen, how it's sorted, and the uploads still going to it. The
// sidebar shows one place's Browser at a time and lets the rest go, so this
// lives with the place, above its Browser, until the place leaves Drive.
import { createSignal } from "solid-js";
import { showError, showToast, type PaperFileViewFiles, type PaperFileViewRef, type PaperFileViewSort } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { parentOf, shortName } from "./lib/contract";
import { createFiles } from "./lib/files";
import { createUploads } from "./lib/uploads";
import { placeOf } from "./places";
import { t } from "./lang";

export function createPlaceView(key: string) {
    const { computer, place } = placeOf(key);
    const files = createFiles(driveOn(computer).calls, place);
    const [folder, setFolder] = createSignal("");
    const [selection, setSelection] = createSignal<string[]>([]);
    const [sort, setSort] = createSignal<PaperFileViewSort>({ key: "name", dir: 1 });
    // the Browser showing this place now, if one is: an upload that lands lists its folder again there
    let shown: PaperFileViewRef | undefined;

    const uploads = createUploads(files, {
        landed: (entry) => void shown?.reload(parentOf(entry.path)),
        failed: (name, err) => showError(t("files.uploadFailed", { name: shortName(name) }), err),
        finished: (landed) => {
            if (landed > 0) showToast({ title: t("files.uploaded", { count: landed }), icon: "cloud_done", variant: "success" });
        },
    });

    /** Uploads files and folders from the device into a folder. */
    async function upload({ files: picked, folders }: PaperFileViewFiles, into: string) {
        try {
            const made = folders.length === 0 ? [] : (await driveOn(computer).calls.makeFolders({ place, folder: into, paths: folders })).paths;
            const folderOf = new Map(folders.map((path, i) => [path, made[i]!]));
            uploads.add(picked.map(({ file, path }) => ({ file, folder: path.includes("/") ? folderOf.get(parentOf(path))! : into })));
            if (made.length > 0) void shown?.reload(into);
        } catch (err) {
            showError(picked.length === 1 ? t("files.uploadFailed", { name: shortName(picked[0]!.file.name) }) : t("files.uploadFolderFailed"), err);
        }
    }

    return {
        upload,
        files,
        uploads,
        folder,
        setFolder,
        selection,
        setSelection,
        sort,
        setSort,
        /** What this window brought here landed: it's chosen, if its folder is open. */
        async landed(paths: readonly string[]) {
            const view = shown;
            if (!view) return;
            await view.reload(folder());
            const here = paths.filter((p) => parentOf(p) === folder());
            if (here.length === 0 || shown !== view) return;
            setSelection(here);
            view.focus();
        },
        /** A Browser shows this place: its view hears the uploads that land, until it's let go. */
        show(view: PaperFileViewRef): () => void {
            shown = view;
            return () => {
                if (shown === view) shown = undefined;
                // what it showed is read again when it's back: a hidden place holds no file in memory
                files.clear();
            };
        },
        /** The place left Drive: its uploads stop, and what it read is let go. */
        dispose() {
            uploads.cancel();
            shown = undefined;
            files.clear();
        },
    };
}

export type PlaceView = ReturnType<typeof createPlaceView>;
