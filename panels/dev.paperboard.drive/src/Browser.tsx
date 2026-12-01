// One place's files: a thin bar with where you are and what you can do, and
// the files filling the rest. Folders open in place; a file opens in a
// preview over the page, Space looks at it quickly, and arrows move to the
// next one while it's open. A Browser shows one place's view (placeView.ts),
// which keeps its folder, choice and uploads while another place is shown.
import { batch, createEffect, createMemo, createSignal, mapArray, on, onCleanup, onMount, Show, untrack } from "solid-js";
import {
    ancestorPaths,
    createPaperFileViewDropTarget,
    createPlace,
    PaperButton,
    PaperContextMenu,
    PaperContextMenuHeader,
    PaperContextMenuItem,
    PaperEmptyState,
    PaperFileView,
    PaperFlex,
    PaperIcon,
    PaperModal,
    PaperPreviewModal,
    PaperText,
    paperPreviewThumbnail,
    previewKind,
    showError,
    showToast,
    useContextMenuState,
    type PaperFileViewDrop,
    type PaperFileViewEntry,
    type PaperFileViewRef,
    type PaperFileViewThumbnailOptions,
} from "@mileniumhq/paperui";
import { onComputer } from "@mileniumhq/paperapi";
import { driveOn } from "./client";
import type { Drops } from "./drops";
import { baseOf, PANEL_ID, parentOf, type DriveEntry } from "./lib/contract";
import { mediaType, PREVIEW_MAX_BYTES, THUMBNAIL_MAX_BYTES } from "./lib/files";
import type { PlaceView } from "./placeView";
import type { PlacedPlace, PlacedTransfer } from "./places";
import Transfers from "./Transfers";
import ViewBar, { type ViewMode } from "./ViewBar";
import styles from "./Browser.module.css";

// a thumbnail this small (in CSS pixels) is a list row's
const SMALL_THUMBNAIL = 40;
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);
const mod = (e: KeyboardEvent) => (isMac() ? e.metaKey : e.ctrlKey);
const keyName = (key: string) => (isMac() ? `⌘${key}` : `Ctrl+${key}`);
// the view lists what the service gave it, so its entries are the service's
const asDrive = (entry: PaperFileViewEntry) => entry as DriveEntry;

export interface BrowserProps {
    place: PlacedPlace;
    /** what's on its way here */
    transfers: readonly PlacedTransfer[];
    drops: Drops;
    mode: ViewMode;
    onMode: (mode: ViewMode) => void;
    /** what's kept for the place while it isn't shown */
    view: PlaceView;
    /** lets the disk go; the sidebar's Eject does the same */
    onEject: () => void;
}

export default function Browser(props: BrowserProps) {
    // a Browser is made for one place, and its view is made with the place: read once
    const kept = untrack(() => props.view);
    const { files, uploads, folder, setFolder, selection, setSelection, sort, setSort } = kept;
    const place = () => props.place.id;
    // nor does it move to another computer
    const drive = untrack(() => driveOn(props.place.computer));
    let view: PaperFileViewRef | undefined;
    let uploadInput!: HTMLInputElement;

    // ---------- where ----------
    function go(to: string, select: string[] = []) {
        batch(() => {
            setFolder(to);
            setSelection(select);
        });
    }
    const goUp = () => {
        if (folder() === "") return;
        go(parentOf(folder()), [folder()]);
    };

    // each folder on the way to this one is a place, left for the folder it is in
    createMemo(
        mapArray(
            () => ancestorPaths(folder()),
            (path) => createPlace({ open: () => true, title: () => baseOf(path), onBack: () => go(parentOf(path), [path]) }),
        ),
    );

    const chosen = () => selection().map((p) => view?.entry(p)).filter((e): e is PaperFileViewEntry => !!e);

    // ---------- other windows and flows change files too ----------
    onMount(() => {
        const off = drive.events.changed((change) => {
            if (change.place !== place()) return;
            for (const f of change.folders) void view?.reload(f);
        });
        onCleanup(off);
        // what this window brought here is chosen where it landed
        onCleanup(
            drive.events.arrived(async ({ id, place: to, paths }) => {
                if (to !== place() || !props.drops.wasBegunHere(id)) return;
                await view?.reload(folder());
                const here = paths.filter((p) => parentOf(p) === folder());
                if (here.length === 0) return;
                setSelection(here);
                view?.focus();
            }),
        );
        // and while the connection was lost, those changes were said to nobody
        onCleanup(drive.onChanged(() => void view?.reload()));
    });

    // ---------- the preview ----------
    type Look = { entry: DriveEntry; src?: string; error?: string; tooBig: boolean };
    const [look, setLook] = createSignal<Look | null>(null);
    let lookToken = 0;
    let releaseLook = () => {};
    async function preview(entry: DriveEntry) {
        const token = ++lookToken;
        releaseLook();
        releaseLook = () => {};
        const tooBig = entry.size > PREVIEW_MAX_BYTES;
        setLook({ entry, tooBig });
        // a file this big is a card with Download: reading it whole would fill the page's memory
        if (tooBig || !previewKind(entry.name)) return;
        const held = files.hold(entry);
        releaseLook = held.release;
        try {
            const src = await held.url;
            if (token === lookToken) setLook({ entry, src, tooBig });
        } catch (err) {
            if (token === lookToken) setLook({ entry, error: `“${entry.name}” couldn't be read: ${err instanceof Error ? err.message : String(err)}`, tooBig });
        }
    }
    // a closed preview still shows its file while it fades: that file is let go once it has left
    let releaseLeaving = () => {};
    const closeLook = () => {
        lookToken++;
        releaseLeaving();
        releaseLeaving = releaseLook;
        releaseLook = () => {};
        setLook(null);
        view?.focus();
    };
    onCleanup(() => {
        releaseLook();
        releaseLeaving();
    });
    // the preview follows the choice as arrows move it
    createEffect(
        on(selection, (paths) => {
            const shown = look();
            if (!shown || paths.length !== 1 || paths[0] === shown.entry.path) return;
            const entry = view?.entry(paths[0]);
            if (entry?.kind === "file") void preview(asDrive(entry));
        }),
    );
    // arrows under the preview walk the files beside it; Space closes it, as it opened it
    const onLookKeys = (e: KeyboardEvent) => {
        if (!look() || e.defaultPrevented) return;
        if (e.key === " " && !(e.target as HTMLElement).closest("input, textarea, video, audio")) {
            e.preventDefault();
            e.stopPropagation();
            return closeLook();
        }
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        if ((e.target as HTMLElement).closest("input, textarea, video, audio, [role=slider]")) return;
        e.preventDefault();
        e.stopPropagation();
        view?.step(e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1);
    };
    window.addEventListener("keydown", onLookKeys, true);
    onCleanup(() => window.removeEventListener("keydown", onLookKeys, true));

    const open = (entry: PaperFileViewEntry) => (entry.kind === "folder" ? go(entry.path) : void preview(asDrive(entry)));

    // ---------- thumbnails, for files near the screen ----------
    async function thumbnail(entry: PaperFileViewEntry, options: PaperFileViewThumbnailOptions): Promise<Blob | null> {
        const kind = previewKind(entry.name);
        const size = entry.size ?? 0;
        if (!kind || size === 0 || size > THUMBNAIL_MAX_BYTES) return null;
        // a page of text, shrunk to a list row's icon, is a blank square: its symbol says more
        if (options.edge <= SMALL_THUMBNAIL && kind !== "image" && kind !== "video" && kind !== "model") return null;
        const held = files.hold(asDrive(entry), options.signal);
        try {
            const src = await held.url;
            return await paperPreviewThumbnail({ src, name: entry.name, type: mediaType(entry.name), kind }, { size: options.size, signal: options.signal });
        } finally {
            held.release();
        }
    }

    // ---------- changing files ----------
    async function download(entry: PaperFileViewEntry) {
        try {
            // by where it is on the computer: every place's files save the same way
            const result = await onComputer(props.place.computer).files.exportFile(`${props.place.location.replace(/[\\/]+$/, "")}/${entry.path}`, PANEL_ID, { suggestedName: entry.name, onComputer: true });
            if (result.status === "exported") showToast({ title: `Downloaded “${entry.name}”`, icon: "download", variant: "success" });
        } catch (err) {
            showError(`Couldn't download “${entry.name}”`, err);
        }
    }

    async function rename(entry: PaperFileViewEntry, name: string) {
        try {
            const renamed = await drive.calls.rename({ place: place(), path: entry.path, name });
            await view?.reload(parentOf(entry.path));
            setSelection([renamed.path]);
        } catch (err) {
            showError(`Couldn't rename “${entry.name}”`, err);
        }
    }

    async function newFolder() {
        const taken = new Set((view?.entries() ?? []).filter((e) => parentOf(e.path) === folder()).map((e) => e.name));
        let name = "New folder";
        for (let n = 2; taken.has(name); n++) name = `New folder ${n}`;
        try {
            const made = await drive.calls.createFolder({ place: place(), folder: folder(), name });
            await view?.reload(folder());
            setSelection([made.path]);
            view?.rename(made.path);
        } catch (err) {
            showError("Couldn't make a folder", err);
        }
    }

    // deleting is for good, so it's asked first
    const [deleting, setDeleting] = createSignal<PaperFileViewEntry[]>([]);
    const askDelete = (entries: PaperFileViewEntry[]) => entries.length && setDeleting(entries);
    async function confirmDelete() {
        const entries = deleting();
        setDeleting([]);
        try {
            await drive.calls.delete({ place: place(), paths: entries.map((e) => e.path) });
            setSelection([]);
            await Promise.all([...new Set(entries.map((e) => parentOf(e.path)))].map((f) => view?.reload(f)));
        } catch (err) {
            showError(entries.length === 1 ? `Couldn't delete “${entries[0].name}”` : `Couldn't delete ${entries.length} items`, err);
            await view?.reload();
        }
        view?.focus();
    }
    const deleteTitle = () => (deleting().length === 1 ? `Delete “${deleting()[0].name}”?` : `Delete ${deleting().length} items?`);
    const deleteText = () => {
        const entries = deleting();
        const folders = entries.filter((e) => e.kind === "folder").length;
        const what = entries.length === 1 ? (folders ? "This folder and everything in it" : "This file") : folders ? "These items, and everything in their folders," : "These files";
        return `${what} will be deleted for good. This can't be undone.`;
    };

    // ---------- dragging ----------
    const source = () => props.place.key;
    const crumbDrop = createPaperFileViewDropTarget({
        onDrop: (d) => props.drops.drop(d, source()),
        rule: (drag, _to, asked) => props.drops.rule(drag, source(), asked),
        onHold: (to) => to !== folder() && go(to),
    });

    // ---------- keys the panel keeps: the view takes the ones that move through files ----------
    function onKeyDown(e: KeyboardEvent) {
        if (e.defaultPrevented || (e.target as HTMLElement).closest("input, textarea")) return;
        if (mod(e) && e.shiftKey && e.key.toLowerCase() === "n") {
            e.preventDefault();
            return void newFolder();
        }
        if ((e.key === "ArrowUp" && (mod(e) || e.altKey)) || (e.key === "Backspace" && !e.metaKey && !e.ctrlKey)) {
            e.preventDefault();
            goUp();
        }
    }

    // ---------- the context menu ----------
    const menu = useContextMenuState();
    const [menuOn, setMenuOn] = createSignal<PaperFileViewEntry[]>([]);
    const menuEntry = () => (menuOn().length === 1 ? menuOn()[0] : null);

    const crumbs = createMemo(() => ["", ...ancestorPaths(folder())]);
    const title = () => (folder() === "" ? props.place.title : baseOf(folder()));
    const emptyTitle = () => (folder() !== "" ? "This folder is empty" : props.place.kind === "own" ? "Your drive is empty" : `“${props.place.title}” is empty`);

    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0} class={styles.app} onKeyDown={onKeyDown}>
            <ViewBar
                crumbs={crumbs().map((path) => ({ path, label: path === "" ? props.place.title : baseOf(path) }))}
                onGo={(to) => to !== folder() && go(to, [ancestorPaths(folder()).find((path) => parentOf(path) === to) ?? ""].filter(Boolean))}
                mode={props.mode}
                onMode={props.onMode}
                drops={{ handlers: (to) => crumbDrop.handlers(to, source()), isOver: (to) => crumbDrop.isOver(to, source()), dragging: crumbDrop.dragging }}
            >
                <Show when={props.place.kind === "disk"}>
                    <PaperButton icon variant="text" size="small" aria-label={`Eject “${props.place.name}”`} title="Eject" onClick={() => props.onEject()}>
                        eject
                    </PaperButton>
                </Show>
                <PaperButton icon variant="text" size="small" aria-label="New folder" title={`New folder (${keyName("Shift+N")})`} onClick={() => void newFolder()}>
                    create_new_folder
                </PaperButton>
                <PaperButton variant="primary" size="small" aria-label="Upload" onClick={() => uploadInput.click()}>
                    <PaperIcon zeroHeight>upload</PaperIcon>
                    <span class={styles.wideOnly}>Upload</span>
                </PaperButton>
            </ViewBar>

            <PaperFlex direction="column" flex minHeight={0}>
                <PaperFileView
                    aria-label={title()}
                    folder={folder()}
                    list={(f) => drive.calls.list({ place: place(), folder: f })}
                    mode={props.mode}
                    selection={selection()}
                    onSelectionChange={setSelection}
                    onOpen={open}
                    onQuickLook={(entry) => (look() ? closeLook() : entry.kind === "file" ? void preview(asDrive(entry)) : undefined)}
                    onRename={rename}
                    onDelete={askDelete}
                    onDrop={(d) => props.drops.drop(d, source())}
                    dropRule={(drag, _to, asked) => props.drops.rule(drag, source(), asked)}
                    source={source()}
                    onContextMenu={(e, entry) => {
                        setMenuOn(entry ? chosen() : []);
                        menu.openAtMouse(e);
                    }}
                    thumbnail={thumbnail}
                    sort={sort()}
                    onSortChange={setSort}
                    empty={
                        <PaperEmptyState
                            icon="cloud_upload"
                            title={emptyTitle()}
                            description="Drop files here, or press Upload."
                        >
                            <PaperButton variant="primary" onClick={() => uploadInput.click()}>
                                <PaperIcon zeroHeight>upload</PaperIcon>
                                Upload
                            </PaperButton>
                        </PaperEmptyState>
                    }
                    ref={(v) => {
                        view = v;
                        onCleanup(kept.show(v));
                    }}
                />
            </PaperFlex>

            <Transfers view={props.view} transfers={props.transfers} />

            <input
                ref={uploadInput}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                    uploads.add([...(e.currentTarget.files ?? [])], folder());
                    e.currentTarget.value = "";
                }}
            />

            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <Show
                    when={menuOn().length}
                    fallback={
                        <>
                            <PaperContextMenuItem icon="create_new_folder" keybind={keyName("Shift+N")} onClick={() => void newFolder()}>
                                New folder
                            </PaperContextMenuItem>
                            <PaperContextMenuItem icon="upload" onClick={() => uploadInput.click()}>
                                Upload files…
                            </PaperContextMenuItem>
                        </>
                    }
                >
                    <PaperContextMenuHeader>{menuEntry()?.name ?? `${menuOn().length} items`}</PaperContextMenuHeader>
                    <Show when={menuEntry()}>
                        {(entry) => (
                            <>
                                <PaperContextMenuItem icon={entry().kind === "folder" ? "folder_open" : "visibility"} keybind="Enter" onClick={() => open(entry())}>
                                    Open
                                </PaperContextMenuItem>
                                <Show when={entry().kind === "file"}>
                                    <PaperContextMenuItem icon="download" onClick={() => void download(entry())}>
                                        Download
                                    </PaperContextMenuItem>
                                </Show>
                                <PaperContextMenuItem icon="edit" keybind="F2" onClick={() => view?.rename(entry().path)}>
                                    Rename
                                </PaperContextMenuItem>
                            </>
                        )}
                    </Show>
                    <PaperContextMenuItem icon="delete" danger keybind={isMac() ? "⌘⌫" : "Delete"} onClick={() => askDelete(menuOn())}>
                        Delete
                    </PaperContextMenuItem>
                </Show>
            </PaperContextMenu>

            <PaperModal
                open={deleting().length > 0}
                onClose={() => setDeleting([])}
                title={deleteTitle()}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setDeleting([])}>
                            Cancel
                        </PaperButton>
                        <PaperButton variant="danger" autofocus onClick={() => void confirmDelete()}>
                            Delete
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">{deleteText()}</PaperText>
            </PaperModal>

            <PaperPreviewModal
                open={look() !== null}
                name={look()?.entry.name ?? ""}
                src={look()?.src}
                type={look() ? mediaType(look()!.entry.name) : undefined}
                kind={look()?.tooBig ? null : undefined}
                size={look()?.entry.size}
                error={look()?.error}
                onClose={closeLook}
                onExited={() => {
                    releaseLeaving();
                    releaseLeaving = () => {};
                }}
                actions={
                    <PaperButton size="small" onClick={() => look() && void download(look()!.entry)}>
                        <PaperIcon zeroHeight>download</PaperIcon>
                        Download
                    </PaperButton>
                }
            />
        </PaperFlex>
    );
}

/** A linked folder that isn't there (its disk is unplugged): it says where it was, and can be let go. */
export function MissingPlace(props: { place: PlacedPlace; onUnlink: () => void }) {
    return (
        <PaperFlex fullWidth fullHeight align="center" justify="center" padding="double" class={styles.app}>
            <PaperEmptyState icon="folder_off" title={`“${props.place.name}” isn't here right now`} description={`Drive shows it again once ${props.place.location} is back.`}>
                <PaperButton onClick={() => props.onUnlink()}>
                    <PaperIcon zeroHeight>link_off</PaperIcon>
                    Unlink
                </PaperButton>
            </PaperEmptyState>
        </PaperFlex>
    );
}
