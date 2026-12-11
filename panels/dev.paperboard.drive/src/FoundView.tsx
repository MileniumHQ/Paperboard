// Files from many folders in one view, such as the recent or starred ones, or what a
// search found: each says where it is. They open here, and can be shown in
// the folder they're in.
import { createEffect, createSignal, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import {
    PaperContextMenu,
    PaperContextMenuHeader,
    PaperContextMenuItem,
    PaperFileView,
    PaperSeparator,
    showError,
    useContextMenuState,
    type PaperFileViewEntry,
    type PaperFileViewRef,
    type PaperFileViewSort,
} from "@mileniumhq/paperui";
import { driveOn } from "./client";
import type { Clipboard } from "./clipboard";
import type { Downloads } from "./downloads";
import { trash, what } from "./drops";
import { elsewhere, isMac, keyName } from "./keys";
import { t } from "./lang";
import { parentOf, type DriveEntry } from "./lib/contract";
import { createFiles } from "./lib/files";
import { whereOf, type PlacedPlace } from "./places";
import { createPreview } from "./preview";
import { StarItem, type Stars } from "./stars";
import type { Undo } from "./undo";
import type { ViewMode } from "./ViewBar";
import { createThumbnail } from "./thumbnail";

export interface Found {
    place: PlacedPlace;
    entry: DriveEntry;
    /** the date it shows; when it changed by default */
    at?: number;
}

export interface FoundViewProps {
    label: string;
    found: readonly Found[];
    /** what is being looked at: a new one begins with nothing chosen */
    of?: string;
    mode: ViewMode;
    sort: PaperFileViewSort;
    onSort: (sort: PaperFileViewSort) => void;
    dateLabel?: string;
    downloads: Downloads;
    clipboard: Clipboard;
    undo: Undo;
    stars: Stars;
    /** goes to the folder a file is in, with the file chosen; or into a folder */
    onShow: (place: PlacedPlace, folder: string, path?: string) => void;
    /** some were moved to the trash */
    onGone?: (some: readonly Found[]) => void;
    empty: JSX.Element;
}

const keyOf = ({ place, entry }: Found) => `${place.key}//${entry.path}`;

export default function FoundView(props: FoundViewProps) {
    let view: PaperFileViewRef | undefined;
    const [selection, setSelection] = createSignal<string[]>([]);
    const byKey = (key: string) => props.found.find((one) => keyOf(one) === key);
    const asEntry = (one: Found): PaperFileViewEntry => ({ ...one.entry, path: keyOf(one), where: whereOf(one.place, one.entry.path), ...(one.at === undefined ? {} : { modified: one.at }) });

    createEffect(on(() => props.found, () => void view?.reload(), { defer: true }));
    createEffect(on(() => props.of, () => setSelection([]), { defer: true }));

    // each place's files are read through the place
    const files = new Map<string, ReturnType<typeof createFiles>>();
    const filesOf = (place: PlacedPlace) => {
        let reads = files.get(place.key);
        if (!reads) files.set(place.key, (reads = createFiles(driveOn(place.computer).calls, place.id)));
        return reads;
    };
    onCleanup(() => {
        for (const reads of files.values()) reads.clear();
    });
    const thumbnail = createThumbnail((entry) => {
        const one = byKey(entry.path);
        return one ? { entry: one.entry, files: filesOf(one.place) } : null;
    });

    const look = createPreview({
        step: (delta) => view?.step(delta),
        closed: () => view?.focus(),
        onDownload: () => {
            const one = byKey(selection()[0] ?? "");
            if (one) download([one]);
        },
    });
    const preview = (one: Found) => look.open(one.entry, filesOf(one.place), whereOf(one.place, one.entry.path));
    createEffect(
        on(selection, (keys) => {
            const one = keys.length === 1 ? byKey(keys[0]) : undefined;
            if (look.entry() && one?.entry.kind === "file" && one.entry !== look.entry()) preview(one);
        }),
    );

    const open = (one: Found) => (one.entry.kind === "folder" ? props.onShow(one.place, one.entry.path) : preview(one));
    /** what is done to several is done to each place's own */
    const byPlace = (chosen: readonly Found[]) => [...new Map(chosen.map((one) => [one.place.key, chosen.filter((other) => other.place.key === one.place.key)])).values()];
    const download = (chosen: readonly Found[]) => {
        for (const some of byPlace(chosen)) void props.downloads.download(some[0].place, some.map(({ entry }) => entry));
    };
    async function toTrash(chosen: readonly Found[]) {
        for (const some of byPlace(chosen)) {
            try {
                const { cannot } = await trash(some[0].place, some.map(({ entry }) => entry.path), props.undo);
                if (cannot !== null) throw new Error(t("found.cannotTrash", { why: cannot }));
                props.onGone?.(some);
            } catch (err) {
                showError(t("files.deleteFailed", { what: what(some.map(({ entry }) => entry.name)) }), err);
            }
        }
    }
    const chosen = () => selection().flatMap((key) => byKey(key) ?? []);
    const copy = (some: readonly Found[], event?: ClipboardEvent) => {
        // a copy is of one place: the rest would have to be pasted on their own
        const [first] = byPlace(some);
        if (first) props.clipboard.put({ from: first[0].place.key, paths: first.map(({ entry }) => entry.path), effect: "copy" }, event);
    };
    const onCopy = (e: ClipboardEvent) => {
        if (e.defaultPrevented || elsewhere(e.target) || !document.getSelection()?.isCollapsed || chosen().length === 0) return;
        copy(chosen(), e);
    };
    onMount(() => {
        document.addEventListener("copy", onCopy);
        onCleanup(() => document.removeEventListener("copy", onCopy));
    });

    const menu = useContextMenuState();
    const [menuOn, setMenuOn] = createSignal<Found[]>([]);
    const one = () => (menuOn().length === 1 ? menuOn()[0] : null);

    return (
        <>
            <PaperFileView
                aria-label={props.label}
                folder=""
                flat
                list={async () => props.found.map(asEntry)}
                mode={props.mode}
                selection={selection()}
                onSelectionChange={setSelection}
                onOpen={(entry) => {
                    const at = byKey(entry.path);
                    if (at) open(at);
                }}
                onQuickLook={(entry) => {
                    const at = byKey(entry.path);
                    if (look.entry()) look.close();
                    else if (at?.entry.kind === "file") preview(at);
                }}
                onDelete={() => void toTrash(chosen())}
                onContextMenu={(e, entry) => {
                    if (!entry) return;
                    setMenuOn(chosen());
                    menu.openAtMouse(e);
                }}
                thumbnail={thumbnail}
                sort={props.sort}
                onSortChange={props.onSort}
                dateLabel={props.dateLabel}
                empty={props.empty}
                ref={(v) => (view = v)}
            />
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <PaperContextMenuHeader>{one()?.entry.name ?? t("files.items", { count: menuOn().length })}</PaperContextMenuHeader>
                <Show when={one()}>
                    {(at) => (
                        <>
                            <PaperContextMenuItem icon={at().entry.kind === "folder" ? "folder_open" : "visibility"} keybind="Enter" /* strings: key name */ onClick={() => open(at())}>
                                {t("common.open")}
                            </PaperContextMenuItem>
                            <PaperContextMenuItem icon="folder" onClick={() => props.onShow(at().place, parentOf(at().entry.path), at().entry.path)}>
                                {t("found.showInFolder")}
                            </PaperContextMenuItem>
                        </>
                    )}
                </Show>
                <PaperContextMenuItem icon="download" onClick={() => download(menuOn())}>
                    {one()?.entry.kind === "file" ? t("common.download") : t("common.downloadZip")}
                </PaperContextMenuItem>
                <Show when={byPlace(menuOn()).length === 1}>
                    <PaperContextMenuItem icon="content_copy" keybind={keyName("C")} onClick={() => copy(menuOn())}>
                        {t("common.copy")}
                    </PaperContextMenuItem>
                </Show>
                <StarItem stars={props.stars} items={menuOn().map(({ place, entry }) => ({ place, path: entry.path }))} />
                <PaperSeparator />
                <PaperContextMenuItem icon="delete" danger keybind={isMac() ? "⌘⌫" : "Delete"} /* strings: key name */ onClick={() => void toTrash(menuOn())}>
                    {t("common.moveToTrash")}
                </PaperContextMenuItem>
            </PaperContextMenu>
            <look.Modal />
        </>
    );
}
