// A computer's panel files, looked at in the browser: what "Open folder" opens
// where there is no file manager to open. At the top is a folder for each
// panel; a panel's own folder is where it starts when that panel is open.
import { createSignal, onCleanup, Show, type Component } from "solid-js";
import {
    createAction,
    PaperButton,
    PaperContextMenu,
    PaperContextMenuHeader,
    PaperContextMenuItem,
    PaperEmptyState,
    PaperFileView,
    paperFileViewInside,
    paperFileViewParent,
    paperFileViewPicked,
    PaperFlex,
    PaperIcon,
    PaperModal,
    PaperPageBar,
    PaperPreviewModal,
    paperPreviewThumbnail,
    PaperSeparator,
    PaperText,
    previewKind,
    previewMediaType,
    showError,
    useContextMenuState,
    type PaperFileViewDrop,
    type PaperFileViewEntry,
    type PaperFileViewFiles,
    type PaperFileViewMode,
    type PaperFileViewRef,
    type PaperFileViewSort,
    type PaperFileViewThumbnailOptions,
    type PaperPreviewKind,
} from "@mileniumhq/paperui";
import { onComputer } from "@mileniumhq/paperapi";
import { createShownWhileClosing } from "../../lib/openings";
import { downloadPanelFile, readPanelFile, uploadPanelFile } from "../../lib/panelFileTransfer";
import { isImportableName } from "../../../../shared/fileTransfer";
import styles from "./FilesModal.module.css";
import { t } from "../../../../shared/lang";

/** Where the window opens. */
export interface FilesAt {
    computerId: string;
    computerName: string;
    /** the panel whose folder it starts in; the top without one */
    panelId?: string;
    /** the computer's panels, each a folder at the top */
    panels: { id: string; name: string }[];
}

export interface FilesModalProps {
    at: FilesAt | null;
    onClose: () => void;
}

// what the shell's page can draw; anything else is a card with Download
const PREVIEWS: readonly (PaperPreviewKind | null)[] = ["image", "video", "audio", "text", "code", "markdown"];
const THUMBNAIL_MAX_BYTES = 10 * 1024 * 1024;
const PREVIEW_MAX_BYTES = 100 * 1024 * 1024;

const FilesModal: Component<FilesModalProps> = (props) => {
    const shown = createShownWhileClosing(() => props.at);
    return (
        <PaperModal open={props.at !== null} onClose={props.onClose} title={t("files.title", { computer: shown()?.value.computerName ?? "" })} size="full" noPadding>
            <PaperFlex direction="column" fullWidth class={styles.window}>
                <Show when={shown()} keyed>
                    {({ value }) => <Files at={value} />}
                </Show>
            </PaperFlex>
        </PaperModal>
    );
};

/** A path's panel, and the path in that panel's storage. */
const split = (path: string) => {
    const [panelId = "", ...rest] = path.split("/");
    return { panelId, path: rest.join("/") };
};
const join = (folder: string, name: string) => (folder === "" ? name : `${folder}/${name}`);
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** a name no entry there has: "notes 2.txt" beside "notes.txt" */
function freeName(name: string, taken: ReadonlySet<string>): string {
    if (!taken.has(name.toLowerCase())) return name;
    const dot = name.lastIndexOf(".");
    const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let n = 2; ; n++) {
        const next = `${base} ${n}${ext}`;
        if (!taken.has(next.toLowerCase())) return next;
    }
}

function Files(props: { at: FilesAt }) {
    const files = onComputer(props.at.computerId).files;
    let view: PaperFileViewRef | undefined;
    let picker!: HTMLInputElement;

    const [folder, setFolder] = createSignal(props.at.panelId ?? "");
    const [selection, setSelection] = createSignal<string[]>([]);
    const [mode, setMode] = createSignal<PaperFileViewMode>("icons");
    const [sort, setSort] = createSignal<PaperFileViewSort>({ key: "name", dir: 1 });
    const atTop = () => folder() === "";
    const go = (to: string) => {
        setFolder(to);
        setSelection([]);
    };

    async function list(where: string): Promise<PaperFileViewEntry[]> {
        if (where === "") return props.at.panels.map(({ id, name }) => ({ name, path: id, kind: "folder" }));
        const { panelId, path } = split(where);
        return (await files.list(path, panelId)).map((entry) => ({ name: entry.name, path: join(where, entry.name), kind: entry.kind, size: entry.kind === "file" ? entry.size : undefined, modified: entry.modified }));
    }
    const reload = (...folders: string[]) => Promise.all([...new Set(folders)].map((one) => view?.reload(one)));
    // someone was elsewhere, and files may have changed meanwhile
    const onFocus = () => void view?.reload();
    window.addEventListener("focus", onFocus);
    onCleanup(() => window.removeEventListener("focus", onFocus));

    const crumbs = () => {
        const parts = folder() === "" ? [] : folder().split("/");
        return parts.map((part, i) => (i === 0 ? (props.at.panels.find(({ id }) => id === part)?.name ?? part) : part));
    };
    const crumbPath = (index: number) => folder().split("/").slice(0, index + 1).join("/");

    // ---------- changing things ----------
    async function rename(entry: PaperFileViewEntry, name: string) {
        const { panelId, path } = split(entry.path);
        const to = join(paperFileViewParent(entry.path), name);
        let renamed = false;
        try {
            if (!isImportableName(name)) throw new Error(t("files.badName", { name }));
            await files.move(path, split(to).path, panelId);
            renamed = true;
        } catch (err) {
            showError(t("files.renameFailed", { name: entry.name }), err);
        }
        await reload(paperFileViewParent(entry.path));
        if (renamed) setSelection([to]);
    }
    async function newFolder() {
        const where = folder();
        try {
            const taken = new Set((await list(where)).map(({ name }) => name.toLowerCase()));
            const path = join(where, freeName(t("files.newFolder"), taken));
            await files.createFolder(split(path).path, split(path).panelId);
            await reload(where);
            if (folder() !== where) return;
            setSelection([path]);
            view?.rename(path);
        } catch (err) {
            showError(t("files.newFolderFailed"), err);
        }
    }
    async function move(chosen: readonly string[], to: string) {
        // what is in a folder that moves goes with it
        const paths = chosen.filter((path) => !chosen.some((other) => other !== path && paperFileViewInside(path, other)));
        for (const path of paths) {
            try {
                await files.move(split(path).path, split(join(to, nameOf(path))).path, split(path).panelId);
            } catch (err) {
                showError(t("files.moveFailed", { name: nameOf(path) }), err);
            }
        }
        await reload(to, ...paths.map(paperFileViewParent));
    }
    const drop = (d: PaperFileViewDrop) => void (d.kind === "files" ? upload(d, d.folder) : move(d.paths, d.folder));
    // a panel's files are its own: they move about in its folder, and files come in there
    const dropRule = ({ paths }: { paths: readonly string[] }, to: string) =>
        to !== "" && paths.every((path) => split(path).panelId === split(to).panelId && paperFileViewParent(path) !== to && !paperFileViewInside(to, path)) ? ("move" as const) : null;

    const [deleting, setDeleting] = createSignal<PaperFileViewEntry[] | null>(null);
    // the question keeps its words while it fades out
    const asked = createShownWhileClosing(deleting);
    const remove = createAction();
    const deleteTitle = () =>
        asked()?.value.length === 1 ? t("files.deleteOne", { name: asked()!.value[0].name }) : t("files.deleteMany", { count: asked()?.value.length ?? 0 });
    async function confirmDelete() {
        const entries = deleting();
        if (!entries) return;
        const failed = entries.length === 1 ? t("files.deleteOneFailed", { name: entries[0].name }) : t("files.deleteManyFailed", { count: entries.length });
        await remove.run(failed, async () => {
            try {
                for (const entry of entries) await files.delete(split(entry.path).path, split(entry.path).panelId, { folders: true });
            } finally {
                setDeleting(null);
                setSelection([]);
                await reload(...entries.map(({ path }) => paperFileViewParent(path)));
            }
        });
    }

    // ---------- in and out ----------
    const [uploading, setUploading] = createSignal<{ name?: string; left: number } | null>(null);
    let stop: AbortController | null = null;
    onCleanup(() => stop?.abort());
    async function upload(picked: PaperFileViewFiles, where: string) {
        if (where === "") return void showError(t("files.notInPanel"), t("files.notInPanelHint"));
        if (uploading()) return void showError(t("files.stillUploading"), t("files.stillUploadingHint"));
        if (picked.files.length === 0 && picked.folders.length === 0) return;
        const mine = (stop = new AbortController());
        setUploading({ left: picked.files.length });
        const { panelId, path: inPanel } = split(where);
        const landed: string[] = [];
        try {
            const taken = new Set((await list(where)).map(({ name }) => name.toLowerCase()));
            // what came in at the top takes a free name, and what's in it goes along
            const tops = new Map<string, string>();
            const placed = (path: string) => {
                const [top, ...rest] = path.split("/") as [string, ...string[]];
                if (!tops.has(top)) {
                    const free = freeName(top, taken);
                    taken.add(free.toLowerCase());
                    tops.set(top, free);
                    landed.push(join(where, free));
                }
                return [tops.get(top)!, ...rest].join("/");
            };
            for (const one of picked.folders) {
                mine.signal.throwIfAborted();
                await files.createFolder(join(inPanel, placed(one)), panelId);
            }
            for (const [i, { file, path }] of picked.files.entries()) {
                setUploading({ name: file.name, left: picked.files.length - i });
                // a name that was taken meanwhile is left to what took it, and isn't tried again: a listing doesn't show all there is
                let inWhere = placed(path);
                const refused = new Set<string>();
                while (!(await uploadPanelFile({ computerId: props.at.computerId, panelId, path: join(inPanel, inWhere) }, file, mine.signal))) {
                    refused.add(nameOf(inWhere).toLowerCase());
                    const beside = new Set([...refused, ...(await list(paperFileViewParent(join(where, inWhere)))).map(({ name }) => name.toLowerCase())]);
                    const next = join(paperFileViewParent(inWhere), freeName(file.name, beside));
                    const at = landed.indexOf(join(where, inWhere));
                    if (at >= 0) landed[at] = join(where, next);
                    inWhere = next;
                }
            }
        } catch (err) {
            if (!mine.signal.aborted) showError(t("files.uploadFailed"), err);
        } finally {
            setUploading(null);
            await reload(where);
            if (folder() === where) setSelection(landed);
        }
    }
    const chosen = () => selection().flatMap((path) => view?.entry(path) ?? []);
    async function download(entries: readonly PaperFileViewEntry[]) {
        for (const entry of entries) {
            try {
                // they chose no place for one: the rest aren't asked about either
                if (!(await downloadPanelFile({ computerId: props.at.computerId, ...split(entry.path) }))) return;
            } catch (err) {
                showError(t("files.downloadFailed", { name: entry.name }), err);
            }
        }
    }

    // ---------- looking at a file ----------
    const [look, setLook] = createSignal<{ entry: PaperFileViewEntry; src?: string; error?: string } | null>(null);
    let token = 0;
    let reading: AbortController | null = null;
    let shownUrl: string | null = null;
    const letGo = () => {
        if (shownUrl) URL.revokeObjectURL(shownUrl);
        shownUrl = null;
    };
    onCleanup(() => {
        token++;
        reading?.abort();
        letGo();
    });
    // Markdown as it is written: drawn, it would load what it names
    const kindOf = (entry: PaperFileViewEntry) => (!canShow(entry) ? null : previewKind(entry.name) === "markdown" ? "text" : undefined);
    const canShow = (entry: PaperFileViewEntry) => (entry.size ?? 0) <= PREVIEW_MAX_BYTES && PREVIEWS.includes(previewKind(entry.name));
    async function preview(entry: PaperFileViewEntry) {
        const mine = ++token;
        reading?.abort();
        const read = (reading = new AbortController());
        setLook({ entry });
        if (!canShow(entry)) return;
        try {
            const blob = await readPanelFile({ computerId: props.at.computerId, ...split(entry.path) }, read.signal);
            if (mine !== token) return;
            letGo();
            shownUrl = URL.createObjectURL(blob.slice(0, blob.size, previewMediaType(entry.name)));
            setLook({ entry, src: shownUrl });
        } catch (err) {
            if (mine === token) setLook({ entry, error: t("files.readFailed", { name: entry.name, reason: err instanceof Error ? err.message : String(err) }) });
        }
    }
    const thumbnail = async (entry: PaperFileViewEntry, options: PaperFileViewThumbnailOptions): Promise<Blob | null> => {
        if (!entry.size || entry.size > THUMBNAIL_MAX_BYTES || previewKind(entry.name) !== "image") return null;
        const src = URL.createObjectURL(await readPanelFile({ computerId: props.at.computerId, ...split(entry.path) }, options.signal));
        try {
            return await paperPreviewThumbnail({ src, name: entry.name, kind: "image" }, { size: options.size, signal: options.signal });
        } finally {
            URL.revokeObjectURL(src);
        }
    };
    const closeLook = () => {
        token++;
        reading?.abort();
        setLook(null);
        view?.focus();
    };
    // an arrow under the open preview: the view chooses the next file
    const step = (delta: 1 | -1) => {
        view?.step(delta);
        const [entry] = chosen();
        if (entry?.kind === "file" && entry.path !== look()?.entry.path) void preview(entry);
    };
    const open = (entry: PaperFileViewEntry) => (entry.kind === "folder" ? go(entry.path) : void preview(entry));

    const menu = useContextMenuState();
    const [menuOn, setMenuOn] = createSignal<PaperFileViewEntry[]>([]);
    const one = () => (menuOn().length === 1 ? menuOn()[0] : null);

    return (
        <>
            <PaperPageBar dense title={t("files.panels")} crumbs={crumbs()} onSelectCrumb={(index) => go(index < 0 ? "" : crumbPath(index))}>
                <PaperButton icon size="tiny" variant="text" title={mode() === "icons" ? t("files.asList") : t("files.asIcons")} aria-label={mode() === "icons" ? t("files.asList") : t("files.asIcons")} onClick={() => setMode(mode() === "icons" ? "list" : "icons")}>
                    {mode() === "icons" ? "view_list" : "grid_view"}
                </PaperButton>
                <PaperButton icon size="tiny" variant="text" title={t("files.newFolder")} aria-label={t("files.newFolder")} disabled={atTop()} onClick={() => void newFolder()}>
                    create_new_folder
                </PaperButton>
                <PaperButton size="tiny" disabled={atTop() || uploading() !== null} onClick={() => picker.click()}>
                    <PaperIcon zeroHeight>upload</PaperIcon>
                    {t("files.upload")}
                </PaperButton>
                <input
                    ref={picker}
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => {
                        void upload(paperFileViewPicked([...(e.currentTarget.files ?? [])]), folder());
                        e.currentTarget.value = "";
                    }}
                />
            </PaperPageBar>
            <PaperFlex direction="column" flex fullWidth minHeight={0}>
                <PaperFileView
                    aria-label={crumbs().at(-1) ?? t("files.panels")}
                    folder={folder()}
                    list={list}
                    mode={mode()}
                    flat={atTop()}
                    selection={selection()}
                    onSelectionChange={setSelection}
                    onOpen={open}
                    onQuickLook={(entry) => entry.kind === "file" && void preview(entry)}
                    onRename={atTop() ? undefined : rename}
                    onDelete={atTop() ? undefined : (entries) => setDeleting(entries)}
                    onDrop={drop}
                    dropRule={dropRule}
                    draggable={!atTop()}
                    onContextMenu={(e, entry) => {
                        if (atTop()) return;
                        setMenuOn(entry ? chosen() : []);
                        menu.openAtMouse(e);
                    }}
                    thumbnail={thumbnail}
                    sort={sort()}
                    onSortChange={setSort}
                    empty={atTop() ? <PaperEmptyState icon="folder" title={t("files.noPanels")} description={t("files.noPanelsHint")} /> : <PaperEmptyState icon="folder" title={t("files.empty")} description={t("files.emptyHint")} />}
                    ref={(v) => (view = v)}
                />
            </PaperFlex>
            <Show when={uploading()}>
                {(now) => (
                    <PaperFlex direction="row" align="center" gap="half" fullWidth class={styles.uploads}>
                        <PaperFlex flex minWidth={0}>
                            <PaperText preset="body" truncate role="status">
                                {now().name === undefined ? t("files.uploadStarting") : now().left === 1 ? t("files.uploading", { name: now().name! }) : t("files.uploadingMore", { name: now().name!, count: now().left - 1 })}
                            </PaperText>
                        </PaperFlex>
                        <PaperButton size="small" variant="text" onClick={() => stop?.abort()}>
                            {t("common.cancel")}
                        </PaperButton>
                    </PaperFlex>
                )}
            </Show>

            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <Show
                    when={menuOn().length > 0}
                    fallback={
                        <>
                            <PaperContextMenuItem icon="create_new_folder" onClick={() => void newFolder()}>
                                {t("files.newFolder")}
                            </PaperContextMenuItem>
                            <PaperContextMenuItem icon="upload" disabled={uploading() !== null} onClick={() => picker.click()}>
                                {t("files.uploadFiles")}
                            </PaperContextMenuItem>
                        </>
                    }
                >
                    <PaperContextMenuHeader>{one()?.name ?? t("files.items", { count: menuOn().length })}</PaperContextMenuHeader>
                    <Show when={one()}>
                        {(entry) => (
                            <>
                                <PaperContextMenuItem icon={entry().kind === "folder" ? "folder_open" : "visibility"} keybind="Enter" /* strings: key name */ onClick={() => open(entry())}>
                                    {t("library.open")}
                                </PaperContextMenuItem>
                                <PaperContextMenuItem icon="edit" keybind="F2" onClick={() => view?.rename(entry().path)}>
                                    {t("files.rename")}
                                </PaperContextMenuItem>
                            </>
                        )}
                    </Show>
                    <Show when={menuOn().every(({ kind }) => kind === "file")}>
                        <PaperContextMenuItem icon="download" onClick={() => void download(menuOn())}>
                            {t("files.download")}
                        </PaperContextMenuItem>
                    </Show>
                    <PaperSeparator />
                    <PaperContextMenuItem icon="delete" danger keybind="Delete" /* strings: key name */ onClick={() => setDeleting(menuOn())}>
                        {t("files.deleteMenu")}
                    </PaperContextMenuItem>
                </Show>
            </PaperContextMenu>

            <PaperModal
                open={deleting() !== null}
                onClose={() => !remove.busy() && setDeleting(null)}
                size="small"
                title={deleteTitle()}
                footer={
                    <>
                        <PaperButton variant="text" disabled={remove.busy()} onClick={() => setDeleting(null)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton variant="danger" autofocus disabled={remove.busy()} onClick={() => void confirmDelete()}>
                            {t("files.delete")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">{t("files.deleteBody")}</PaperText>
            </PaperModal>

            <PaperPreviewModal
                open={look() !== null}
                name={look()?.entry.name ?? ""}
                src={look()?.src}
                kind={look() ? kindOf(look()!.entry) : undefined}
                size={look()?.entry.size}
                error={look()?.error}
                onClose={closeLook}
                onStep={step}
                onExited={letGo}
                actions={
                    <PaperButton size="small" onClick={() => look() && void download([look()!.entry])}>
                        <PaperIcon zeroHeight>download</PaperIcon>
                        {t("files.download")}
                    </PaperButton>
                }
            />
        </>
    );
}

export default FilesModal;
