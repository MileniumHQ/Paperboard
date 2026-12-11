// One place's files: a thin bar with where you are and what you can do, and
// the files filling the rest. Folders open in place; a file opens in a
// preview over the page, Space looks at it quickly, and arrows move to the
// next one while it's open. A Browser shows one place's view (placeView.ts),
// which keeps its folder, choice and uploads while another place is shown.
import { batch, createEffect, createMemo, createSignal, For, mapArray, on, onCleanup, onMount, Show, untrack } from "solid-js";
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
    PaperInput,
    PaperLoader,
    PaperModal,
    PaperQuote,
    PaperSeparator,
    PaperText,
    paperFileViewPicked,
    showError,
    useContextMenuState,
    type PaperFileViewEntry,
    type PaperFileViewRef,
} from "@mileniumhq/paperui";
import { driveOn } from "./client";
import type { Clipboard } from "./clipboard";
import type { Downloads } from "./downloads";
import { trash, what, type Drops } from "./drops";
import { t } from "./lang";
import { elsewhere, isGoUp, isMac, keyName, mod } from "./keys";
import { baseOf, parentOf, shortName, type DriveEntry } from "./lib/contract";
import type { PlaceView } from "./placeView";
import FoundView from "./FoundView";
import { createSearch } from "./search";
import { createPreview } from "./preview";
import { whereOf, type PlacedPlace, type Places, type PlacedTransfer } from "./places";
import Transfers from "./Transfers";
import { createThumbnail } from "./thumbnail";
import { toProtect, type ToProtect } from "./ProtectWindow";
import type { VersionsOf } from "./VersionsWindow";
import { StarItem, type Stars } from "./stars";
import type { Undo } from "./undo";
import ViewBar, { type ViewMode } from "./ViewBar";
import styles from "./Browser.module.css";
import { PaperboardMark } from "./PaperboardMark";

// the view lists what the service gave it, so its entries are the service's
const asDrive = (entry: PaperFileViewEntry) => entry as DriveEntry;

export interface BrowserProps {
    place: PlacedPlace;
    places: Places;
    /** what's on its way here */
    transfers: readonly PlacedTransfer[];
    drops: Drops;
    downloads: Downloads;
    clipboard: Clipboard;
    undo: Undo;
    stars: Stars;
    mode: ViewMode;
    onMode: (mode: ViewMode) => void;
    foundMode: ViewMode;
    onFoundMode: (mode: ViewMode) => void;
    /** what's kept for the place while it isn't shown */
    view: PlaceView;
    /** goes to a folder of any place, with something in it chosen */
    onShow: (place: PlacedPlace, folder: string, path?: string) => void;
    /** opens how a folder is backed up */
    onProtect: (of: ToProtect) => void;
    /** opens a folder as it was, one of its files chosen */
    onVersions: (of: VersionsOf) => void;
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
    let root!: HTMLDivElement;
    let searchInput!: HTMLInputElement;
    let uploadInput!: HTMLInputElement;
    let uploadFolderInput!: HTMLInputElement;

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

    // ---------- searching, from here or everywhere ----------
    const search = createSearch(props.places, () => ({ place: props.place, folder: folder() }));
    const [finding, setFinding] = createSignal(false);
    const find = () => {
        setFinding(true);
        queueMicrotask(() => searchInput.focus());
    };
    const stopFinding = () => {
        batch(() => {
            setFinding(false);
            search.setQuery("");
        });
        queueMicrotask(() => view?.focus());
    };
    const show = (to: PlacedPlace, at: string, path?: string) => {
        stopFinding();
        props.onShow(to, at, path);
    };
    const searchNote = () => {
        const count = search.found().length;
        if (search.searching()) return count === 0 ? t("search.searching") : t("search.foundSoFar", { count });
        const off = search.everywhere() ? props.places.off() : [];
        return [search.more() ? t("search.foundFirst", { count }) : t("search.found", { count }), off.length > 0 ? t("search.off", { computers: off.join(", ") }) : ""].filter(Boolean).join(" · ");
    };

    // each folder on the way to this one is a place, left for the folder it is in
    createMemo(
        mapArray(
            () => ancestorPaths(folder()),
            (path) => createPlace({ open: () => true, title: () => shortName(baseOf(path), 36), onBack: () => go(parentOf(path), [path]) }),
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
        // and while the connection was lost, those changes were said to nobody
        onCleanup(drive.onChanged(() => void view?.reload()));
    });

    // ---------- the preview ----------
    const look = createPreview({ step: (delta) => view?.step(delta), closed: () => view?.focus(), onDownload: (entry) => download([entry]) });
    const preview = (entry: DriveEntry) => {
        look.open(entry, files, whereOf(props.place, entry.path));
        // quiet: it's only missing from Recents
        drive.calls.opened({ place: place(), path: entry.path }).catch((err) => console.warn("[drive] Recents wasn't told of a file:", err));
    };
    // the preview follows the choice as arrows move it
    createEffect(
        on(selection, (paths) => {
            const shown = look.entry();
            if (!shown || paths.length !== 1 || paths[0] === shown.path) return;
            const entry = view?.entry(paths[0]);
            if (entry?.kind === "file") look.open(asDrive(entry), files, whereOf(props.place, entry.path));
        }),
    );

    const open = (entry: PaperFileViewEntry) => (entry.kind === "folder" ? go(entry.path) : preview(asDrive(entry)));

    const thumbnail = createThumbnail((entry) => ({ entry: asDrive(entry), files }));

    // ---------- changing files ----------
    const download = (entries: readonly PaperFileViewEntry[]) => void props.downloads.download(props.place, entries);

    async function rename(entry: PaperFileViewEntry, name: string) {
        try {
            const renamed = await drive.calls.rename({ place: place(), path: entry.path, name });
            await view?.reload(parentOf(entry.path));
            setSelection([renamed.path]);
            const on = place();
            props.undo.add(t("undo.rename", { name: shortName(entry.name) }), async () => {
                await drive.calls.rename({ place: on, path: renamed.path, name: entry.name });
            });
        } catch (err) {
            showError(t("files.renameFailed", { name: shortName(entry.name) }), err);
        }
    }

    async function newFolder() {
        const taken = new Set((view?.entries() ?? []).filter((e) => parentOf(e.path) === folder()).map((e) => e.name));
        let name = t("files.newFolderName");
        for (let n = 2; taken.has(name); n++) name = t("files.newFolderNumbered", { number: String(n) });
        try {
            const made = await drive.calls.createFolder({ place: place(), folder: folder(), name });
            await view?.reload(folder());
            setSelection([made.path]);
            view?.rename(made.path);
            const on = place();
            props.undo.add(t("undo.make", { name }), async () => {
                // it's named right after it's made: the rename is undone first
                const { cannot } = await drive.calls.trash({ place: on, paths: [made.path] });
                if (cannot !== null) throw new Error(cannot);
            });
        } catch (err) {
            showError(t("files.newFolderFailed"), err);
        }
    }

    async function toTrash(entries: readonly PaperFileViewEntry[]) {
        if (entries.length === 0) return;
        const paths = entries.map((e) => e.path);
        try {
            const { cannot } = await trash(props.place, paths, props.undo);
            if (cannot !== null) return void setDeleting({ entries: [...entries], why: cannot });
            setSelection([]);
            await reloadAround(entries);
        } catch (err) {
            showError(t("files.deleteFailed", { what: what(entries.map((e) => e.name)) }), err);
            await view?.reload();
        }
    }
    const reloadAround = (entries: readonly PaperFileViewEntry[]) => Promise.all([...new Set(entries.map((e) => parentOf(e.path)))].map((f) => view?.reload(f)));

    // what the trash can't keep is deleted for good, so that's asked first
    const [deleting, setDeleting] = createSignal<{ entries: PaperFileViewEntry[]; why: string } | null>(null);
    const deletingShown = createMemo<ReturnType<typeof deleting>>((last) => deleting() ?? last, null);
    async function confirmDelete() {
        const entries = deleting()?.entries ?? [];
        setDeleting(null);
        try {
            await drive.calls.delete({ place: place(), paths: entries.map((e) => e.path) });
            setSelection([]);
            await reloadAround(entries);
        } catch (err) {
            showError(t("files.deleteFailed", { what: what(entries.map((e) => e.name)) }), err);
            await view?.reload();
        }
        view?.focus();
    }
    const deleteTitle = () => {
        const entries = deletingShown()?.entries ?? [];
        return t("files.deleteForGoodTitle", { what: what(entries.map((e) => e.name)) });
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
        if (mod(e) && !e.shiftKey && e.key.toLowerCase() === "f") {
            e.preventDefault();
            return find();
        }
        // what was found is in other folders: nothing is added to the one behind it
        if (search.active()) return;
        if (mod(e) && e.shiftKey && e.key.toLowerCase() === "n") {
            e.preventDefault();
            return void newFolder();
        }
        if (mod(e) && !e.shiftKey && e.key.toLowerCase() === "d") {
            e.preventDefault();
            return props.drops.duplicate(source(), selection());
        }
        if (isGoUp(e)) {
            e.preventDefault();
            goUp();
        }
    }

    // ---------- the clipboard: the keys for it come as the page's own events ----------
    const mine = (e: Event) => !e.defaultPrevented && !elsewhere(e.target) && (root.contains(e.target as Node) || e.target === document.body);
    const onCopy = (e: ClipboardEvent) => {
        if (!mine(e) || search.active() || selection().length === 0 || !document.getSelection()?.isCollapsed) return;
        props.clipboard.put({ from: source(), paths: selection(), effect: e.type === "cut" ? "move" : "copy" }, e);
    };
    const onPaste = (e: ClipboardEvent) => {
        if (!mine(e) || search.active()) return;
        const picked = [...(e.clipboardData?.files ?? [])];
        e.preventDefault();
        if (picked.length > 0) return void kept.upload(paperFileViewPicked(picked), folder());
        props.drops.paste(source(), folder());
    };
    onMount(() => {
        document.addEventListener("copy", onCopy);
        document.addEventListener("cut", onCopy);
        document.addEventListener("paste", onPaste);
        onCleanup(() => {
            document.removeEventListener("copy", onCopy);
            document.removeEventListener("cut", onCopy);
            document.removeEventListener("paste", onPaste);
        });
    });
    const put = (effect: "copy" | "move") => props.clipboard.put({ from: source(), paths: menuOn().map((e) => e.path), effect });

    // ---------- the context menu ----------
    const menu = useContextMenuState();
    const [menuOn, setMenuOn] = createSignal<PaperFileViewEntry[]>([]);
    const menuEntry = () => (menuOn().length === 1 ? menuOn()[0] : null);

    // ---------- protected folders wear a shield, and Paperboard's data its pinwheel ----------
    const listed = async (f: string) => {
        const entries = await drive.calls.list({ place: place(), folder: f });
        return entries.map((entry): PaperFileViewEntry => {
            if (entry.paperboardData) return { ...entry, name: t("browser.paperboardData"), disabled: true, folderSymbol: PaperboardMark };
            const one = entry.kind === "folder" ? props.places.protectedAt(source(), entry.path) : undefined;
            return one ? { ...entry, badge: one.last?.error ? { icon: "gpp_maybe", label: t("browser.lastBackupFailed"), tone: "danger" } : { icon: "shield", label: t("browser.backedUp") } } : entry;
        });
    };
    createEffect(
        on(
            () => props.places.protections().filter((one) => one.placeKey === source()).map((one) => `${one.path} ${one.last?.error ?? ""}`).join("\n"),
            () => void view?.reload(),
            { defer: true },
        ),
    );
    const versionsOf = (entry: PaperFileViewEntry): VersionsOf => (entry.kind === "folder" ? { place: props.place, folder: entry.path } : { place: props.place, folder: parentOf(entry.path), path: entry.path });

    const pasteLabel = () => {
        const paths = props.clipboard.clip()?.paths ?? [];
        return paths.length === 1 ? t("menu.pasteNamed", { name: shortName(baseOf(paths[0]), 36) }) : t("menu.paste", { count: paths.length });
    };

    const crumbs = createMemo(() => ["", ...ancestorPaths(folder())]);
    const title = () => (folder() === "" ? props.place.title : baseOf(folder()));
    const emptyTitle = () => (folder() !== "" ? t("browser.emptyFolder") : props.place.kind === "own" ? t("browser.emptyDrive") : t("browser.emptyPlace", { name: props.place.title }));

    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0} class={styles.app} onKeyDown={onKeyDown} ref={root}>
            <ViewBar
                crumbs={crumbs().map((path) => ({ path, label: path === "" ? props.place.title : baseOf(path) }))}
                onGo={(to) => to !== folder() && go(to, [ancestorPaths(folder()).find((path) => parentOf(path) === to) ?? ""].filter(Boolean))}
                mode={search.active() ? props.foundMode : props.mode}
                onMode={search.active() ? props.onFoundMode : props.onMode}
                sort={sort()}
                onSort={setSort}
                drops={{ handlers: (to) => crumbDrop.handlers(to, source()), isOver: (to) => crumbDrop.isOver(to, source()), dragging: crumbDrop.dragging }}
            >
                <Show when={props.place.kind === "disk"}>
                    <PaperButton icon variant="text" size="small" aria-label={t("browser.ejectNamed", { name: props.place.name })} title={t("common.eject")} onClick={() => props.onEject()}>
                        eject
                    </PaperButton>
                </Show>
                <Show
                    when={finding()}
                    fallback={
                        <PaperButton icon variant="text" size="small" aria-label={t("search.label")} title={t("search.labelWithKey", { key: keyName("F") })} onClick={find}>
                            search
                        </PaperButton>
                    }
                >
                    <PaperFlex direction="row" align="center" gap="half" class={styles.search}>
                        <PaperInput
                            ref={(el) => (searchInput = el)}
                            size="small"
                            icon="search"
                            fullWidth
                            aria-label={t("search.label")}
                            placeholder={t("search.label")}
                            value={search.query()}
                            onInput={(e) => search.setQuery(e.currentTarget.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                    e.preventDefault();
                                    stopFinding();
                                }
                            }}
                        />
                        <PaperButton icon variant="text" size="small" aria-label={t("search.close")} title={t("search.closeWithKey")} onClick={stopFinding}>
                            close
                        </PaperButton>
                    </PaperFlex>
                </Show>
                <PaperButton icon variant="text" size="small" aria-label={t("common.newFolder")} title={t("browser.newFolderWithKey", { key: keyName("Shift+N") })} disabled={search.active()} onClick={(e) => {
                    // a double-click is one folder, as on a desktop
                    if (e.detail < 2) void newFolder();
                }}>
                    create_new_folder
                </PaperButton>
                <PaperButton variant="primary" size="small" aria-label={t("common.upload")} disabled={search.active()} onClick={() => uploadInput.click()}>
                    <PaperIcon zeroHeight>upload</PaperIcon>
                    <span class={styles.wideOnly}>{t("common.upload")}</span>
                </PaperButton>
            </ViewBar>

            <Show when={search.active()}>
                <PaperFlex direction="row" align="center" gap="half" class={styles.scope}>
                    <PaperText preset="caption" color="text-muted">
                        {t("search.in")}
                    </PaperText>
                    <PaperButton size="small" variant={search.everywhere() ? undefined : "text"} aria-pressed={search.everywhere()} onClick={() => search.setEverywhere(true)}>
                        {t("search.everywhere")}
                    </PaperButton>
                    <PaperButton size="small" variant={search.everywhere() ? "text" : undefined} aria-pressed={!search.everywhere()} onClick={() => search.setEverywhere(false)}>
                        {t("files.named", { name: shortName(title(), 32) })}
                    </PaperButton>
                    <PaperFlex flex />
                    <PaperText preset="caption" color="text-muted" role="status">
                        {searchNote()}
                    </PaperText>
                </PaperFlex>
                <Show when={search.failed().length > 0}>
                    <PaperFlex padding="half" fullWidth>
                        <PaperQuote variant="warning" icon="cloud_off" title={t("search.someFailed")}>
                            <For each={search.failed()}>{(why) => <PaperText preset="body">{why}</PaperText>}</For>
                        </PaperQuote>
                    </PaperFlex>
                </Show>
                <PaperFlex direction="column" flex minHeight={0}>
                    <FoundView
                        label={t("search.foundFor", { query: search.query().trim() })}
                        found={search.found()}
                        onGone={search.gone}
                        of={search.query().trim()}
                        mode={props.foundMode}
                        sort={sort()}
                        onSort={setSort}
                        downloads={props.downloads}
                        clipboard={props.clipboard}
                        undo={props.undo}
                        stars={props.stars}
                        onShow={show}
                        empty={
                            <Show when={!search.searching()} fallback={<PaperLoader loaderStatus="indeterminate" label={t("search.searching")} />}>
                                <PaperEmptyState icon="search_off" title={t("search.nothingFound")} description={t("search.nothingCalled", { query: shortName(search.query().trim()) })} />
                            </Show>
                        }
                    />
                </PaperFlex>
            </Show>
            <Show when={!search.active()}>
                <PaperFlex direction="column" flex minHeight={0}>
                    <PaperFileView
                        aria-label={title()}
                        folder={folder()}
                        list={listed}
                        mode={props.mode}
                        selection={selection()}
                        onSelectionChange={setSelection}
                        onOpen={open}
                        onQuickLook={(entry) => (look.entry() ? look.close() : entry.kind === "file" ? preview(asDrive(entry)) : undefined)}
                        onRename={rename}
                        onDelete={(entries) => void toTrash(entries)}
                        faded={props.clipboard.cutFrom(source())}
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
                                description={t("browser.emptyNote")}
                            >
                                <PaperButton variant="primary" onClick={() => uploadInput.click()}>
                                    <PaperIcon zeroHeight>upload</PaperIcon>
                                    {t("common.upload")}
                                </PaperButton>
                            </PaperEmptyState>
                        }
                        ref={(v) => {
                            view = v;
                            onCleanup(kept.show(v));
                            onCleanup(() => (view = undefined));
                        }}
                    />
                </PaperFlex>
            </Show>

            <Transfers view={props.view} transfers={props.transfers} />

            <input
                ref={uploadInput}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                    void kept.upload(paperFileViewPicked([...(e.currentTarget.files ?? [])]), folder());
                    e.currentTarget.value = "";
                }}
            />
            <input
                ref={(el) => {
                    uploadFolderInput = el;
                    el.webkitdirectory = true;
                }}
                type="file"
                hidden
                onChange={(e) => {
                    void kept.upload(paperFileViewPicked([...(e.currentTarget.files ?? [])]), folder());
                    e.currentTarget.value = "";
                }}
            />

            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <Show
                    when={menuOn().length}
                    fallback={
                        <>
                            <PaperContextMenuItem icon="create_new_folder" keybind={keyName("Shift+N")} onClick={() => void newFolder()}>
                                {t("common.newFolder")}
                            </PaperContextMenuItem>
                            <PaperContextMenuItem icon="upload" onClick={() => uploadInput.click()}>
                                {t("menu.uploadFiles")}
                            </PaperContextMenuItem>
                            <PaperContextMenuItem icon="drive_folder_upload" onClick={() => uploadFolderInput.click()}>
                                {t("menu.uploadFolder")}
                            </PaperContextMenuItem>
                            <Show when={props.places.protecting(source(), folder())}>
                                <PaperContextMenuItem icon="history" onClick={() => props.onVersions({ place: props.place, folder: folder() })}>
                                    {t("common.earlierVersions")}
                                </PaperContextMenuItem>
                            </Show>
                            <Show when={props.clipboard.clip()}>
                                <PaperSeparator />
                                <PaperContextMenuItem icon="content_paste" keybind={keyName("V")} onClick={() => props.drops.paste(source(), folder())}>
                                    {pasteLabel()}
                                </PaperContextMenuItem>
                            </Show>
                        </>
                    }
                >
                    <PaperContextMenuHeader>{menuEntry()?.name ?? t("files.items", { count: menuOn().length })}</PaperContextMenuHeader>
                    <Show when={menuEntry()}>
                        {(entry) => (
                            <>
                                <PaperContextMenuItem icon={entry().kind === "folder" ? "folder_open" : "visibility"} keybind="Enter" /* strings: key name */ onClick
={() => open(entry())}>
                                    {t("common.open")}
                                </PaperContextMenuItem>
                                <PaperContextMenuItem icon="edit" keybind="F2" onClick={() => view?.rename(entry().path)}>
                                    {t("common.rename")}
                                </PaperContextMenuItem>
                            </>
                        )}
                    </Show>
                    <Show when={menuEntry()}>
                        {(entry) => (
                            <>
                                <Show when={entry().kind === "folder"}>
                                    <PaperContextMenuItem icon="shield" onClick={() => props.onProtect(toProtect(props.place, entry().path))}>
                                        {props.places.protectedAt(source(), entry().path) ? t("common.backups") : t("common.backUp")}
                                    </PaperContextMenuItem>
                                </Show>
                                <Show when={props.places.protecting(source(), entry().kind === "folder" ? entry().path : parentOf(entry().path))}>
                                    <PaperContextMenuItem icon="history" onClick={() => props.onVersions(versionsOf(entry()))}>
                                        {t("common.earlierVersions")}
                                    </PaperContextMenuItem>
                                </Show>
                            </>
                        )}
                    </Show>
                    <PaperContextMenuItem icon="download" onClick={() => download(menuOn())}>
                        {menuOn().length === 1 && menuEntry()?.kind === "file" ? t("common.download") : t("common.downloadZip")}
                    </PaperContextMenuItem>
                    <StarItem stars={props.stars} items={menuOn().map((e) => ({ place: props.place, path: e.path }))} />
                    <PaperSeparator />
                    <PaperContextMenuItem icon="content_cut" keybind={keyName("X")} onClick={() => put("move")}>
                        {t("common.cut")}
                    </PaperContextMenuItem>
                    <PaperContextMenuItem icon="content_copy" keybind={keyName("C")} onClick={() => put("copy")}>
                        {t("common.copy")}
                    </PaperContextMenuItem>
                    <PaperContextMenuItem icon="file_copy" keybind={keyName("D")} onClick={() => props.drops.duplicate(source(), menuOn().map((e) => e.path))}>
                        {t("common.duplicate")}
                    </PaperContextMenuItem>
                    <PaperSeparator />
                    <PaperContextMenuItem icon="delete" danger keybind={isMac() ? "⌘⌫" : "Delete"} /* strings: key name */ onClick={() => void toTrash(menuOn())}>
                        {t("common.moveToTrash")}
                    </PaperContextMenuItem>
                </Show>
            </PaperContextMenu>

            <PaperModal
                open={deleting() !== null}
                onClose={() => setDeleting(null)}
                title={deleteTitle()}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setDeleting(null)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton variant="danger" autofocus onClick={() => void confirmDelete()}>
                            {t("common.delete")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">{t("files.deleteForGoodBody", { why: deletingShown()?.why ?? "" })}</PaperText>
            </PaperModal>

            <look.Modal />
        </PaperFlex>
    );
}

/** A linked folder that isn't there (its disk is unplugged): it says where it was, and can be let go. */
export function MissingPlace(props: { place: PlacedPlace; onUnlink: () => void }) {
    return (
        <PaperFlex fullWidth fullHeight align="center" justify="center" padding="double" class={styles.app}>
            <PaperEmptyState icon="folder_off" title={t("browser.missingTitle", { name: props.place.name })} description={t("browser.missingNote", { location: props.place.location })}>
                <PaperButton onClick={() => props.onUnlink()}>
                    <PaperIcon zeroHeight>link_off</PaperIcon>
                    {t("common.unlink")}
                </PaperButton>
            </PaperEmptyState>
        </PaperFlex>
    );
}
