// The files of a folder, and the way to it. PaperUI draws them, and what's in them comes from the panel.
import {
    createPaperFileViewDropTarget,
    formatBytes,
    PaperButton,
    PaperContextMenu,
    PaperContextMenuHeader,
    PaperEmptyState,
    PaperFileView,
    PaperFlex,
    PaperIcon,
    PaperLoader,
    PaperPreviewModal,
    PaperText,
    paperFileViewKind,
    previewKind,
    previewMediaType,
    type PaperFileViewDrop,
    type PaperFileViewEntry,
    type PaperFileViewRef,
} from "@mileniumhq/paperui";
import { batch, createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, untrack, type JSX } from "solid-js";
import { lend, whole } from "./files";
import { Listing, type Entry, type Ref } from "./listing";
import { inOrder, Photos, type PhotosRef } from "./photos";
import type { Node } from "./tree";
import type { View } from "./view";
import { lang, longDate, readPanel, say } from "./words";
import { Editor, isWritten, SaveButton, Unsaved, Writing } from "./writing";

export const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const mod = (event: KeyboardEvent) => (mac ? event.metaKey : event.ctrlKey);

/** Someone is typing, or something else has the keyboard than what `own` is in. */
const elsewhere = (target: EventTarget | null, own: Element) =>
    target instanceof Element &&
    (!!target.closest("input:not([type=radio], [type=checkbox]), textarea, [contenteditable], [role=menu]") || target.closest("[role=dialog]") !== own.closest("[role=dialog]"));

/** A file larger than this is a card, as is an empty one, unless it's played, which doesn't take all of it at once. */
const SHOWN = 500 * 1024 * 1024;

/** A file over the page. */
function Look(props: {
    view: View;
    entry?: PaperFileViewEntry;
    /** What to get it by, and whether that's a JPEG in place of the file. */
    file?: string;
    isDrawn: boolean;
    /** What to get by that's known of it, besides what the list says. */
    facts?: string;
    where: string;
    /** What it is in its list, and what's said to have it changed when it can be. */
    own?: Ref;
    onSave: unknown;
    onStep: (delta: 1 | -1) => void;
    onClose: () => void;
    children: JSX.Element;
}) {
    const [src, setSrc] = createSignal<string>();
    const [error, setError] = createSignal<string>();
    const kind = (entry: PaperFileViewEntry) => {
        if (entry.size === 0) return null;
        if (props.isDrawn) return "image";
        const own = previewKind(entry.name);
        return own === "video" || own === "audio" || (entry.size ?? 0) <= SHOWN ? own : null;
    };
    const [writing, setWriting] = createSignal<Writing>();
    /** Whether it can be written in is only known once it's read. */
    const [unread, setUnread] = createSignal(false);
    const [reads, setReads] = createSignal(0);
    const file = createMemo(() => props.file);
    // What a closed one showed is let go once it has left the screen
    let letGo = () => {};
    createEffect(
        on(
            () => [file(), reads()] as const,
            ([file]) => {
                if (!file) return;
                letGo();
                setSrc();
                setError();
                setWriting();
                const { name, ...entry } = props.entry!;
                const own = kind({ name, ...entry });
                const writes = props.onSave !== null && !props.isDrawn && isWritten(name, entry.size);
                setUnread(writes);
                if (!own && !writes) return;
                const stop = new AbortController();
                let back: () => void = () => stop.abort();
                letGo = () => back();
                const got =
                    own === "video" || own === "audio"
                        ? lend(props.view.files, file, false)
                        : whole(props.view.files, file, props.isDrawn ? "image/jpeg" : previewMediaType(name), stop.signal).then(async (blob) => {
                              const text = writes ? await Writing.of(props.view, file, props.own!, props.onSave, blob) : undefined;
                              if (text) {
                                  if (!stop.signal.aborted) setWriting(text);
                                  return ["", () => text.dispose()] as const;
                              }
                              const address = URL.createObjectURL(blob);
                              return [address, () => URL.revokeObjectURL(address)] as const;
                          });
                got.then(
                    ([address, end]) => {
                        if (stop.signal.aborted) return end();
                        back = end;
                        setUnread(false);
                        setSrc(address || undefined);
                    },
                    (error) => stop.signal.aborted || (setUnread(false), setError(error.message)),
                );
            },
        ),
    );
    onCleanup(() => letGo());
    createEffect(on(() => `${props.entry?.size} ${props.entry?.modified}`, () => untrack(writing)?.renew(), { defer: true }));
    const leave = (to: () => void) => (writing() ? writing()!.leave(to) : to());
    const [facts, setFacts] = createSignal<{ label: string; value: string }[]>([]);
    const known = createMemo(() => props.facts);
    createEffect(
        on(known, (file) => {
            setFacts([]);
            if (!file) return;
            const gone = new AbortController();
            onCleanup(() => gone.abort());
            whole(props.view.files, file, "", gone.signal)
                .then((blob) => blob.text())
                // quiet: the file is shown, and why it can't be read is said there
                .then((text) => gone.signal.aborted || setFacts(readPanel(text)), (error) => gone.signal.aborted || console.error("what's known of a file can't be read:", error));
        }),
    );
    const say_ = (key: string) => say("paperui", `files.${key}`);
    const details = (entry: PaperFileViewEntry) => [
        ...facts(),
        { label: say_("kind"), value: paperFileViewKind(entry).label },
        ...(entry.size === undefined ? [] : [{ label: say_("size"), value: formatBytes(entry.size) }]),
        ...(entry.modified === undefined ? [] : [{ label: say_("modified"), value: new Date(entry.modified).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" }) }]),
        ...(props.where ? [{ label: say_("place"), value: props.where }] : []),
    ];
    return (
        <>
            <PaperPreviewModal
                open={!!props.entry}
                name={props.entry?.name ?? ""}
                src={src()}
                error={error()}
                kind={writing() || unread() ? "text" : props.entry && kind(props.entry)}
                size={props.entry?.size}
                details={props.entry && details(props.entry)}
                actions={
                    <>
                        <Show when={writing()} keyed>{(own) => <SaveButton writing={own} />}</Show>
                        {props.children}
                    </>
                }
                onStep={writing()?.asked() ? undefined : (delta) => leave(() => props.onStep(delta))}
                onClose={() => leave(props.onClose)}
                onExited={() => {
                    letGo();
                    setWriting();
                }}
            >
                <Show when={writing()} keyed>
                    {(own) => <Editor writing={own} name={props.entry?.name ?? ""} onAgain={() => setReads((reads) => reads + 1)} />}
                </Show>
            </PaperPreviewModal>
            <Unsaved writing={writing()} name={props.entry?.name ?? ""} />
        </>
    );
}

/** What was let go on a folder, as `FilesPut`. */
function put(view: View, drop: PaperFileViewDrop) {
    const { folder } = drop;
    return drop.kind === "files" ? { folder, offered: view.files.offer(drop) } : { folder, files: view.dragged, copy: drop.effect === "copy" };
}

/** Makes something in the page a folder that files can be let go on. Those of the `moves` lists move. */
export function dropTarget(view: View, on: () => unknown, moves: () => string[], open?: (folder: string) => void) {
    const target = createPaperFileViewDropTarget({
        rule: (drag, _folder, asked) => asked ?? (moves().includes(drag.from) ? "move" : "copy"),
        onDrop: (drop) => view.act(on(), put(view, drop)),
        onHold: open,
    });
    return {
        isOver: target.isOver,
        dragging: target.dragging,
        handlers: (folder: string, list?: string) => (on() === null ? {} : target.handlers(folder, list)),
    };
}

export function FileView(props: { view: View; node: Node; draw: (nodes: Node[], about?: () => unknown) => JSX.Element }) {
    const { view } = props;
    const [selection, setSelection] = createSignal<string[]>([]);
    const [menu, setMenu] = createSignal<{ x: number; y: number; title: string; items: () => Node[] }>();
    let own: Pick<PaperFileViewRef, "reload" | "rename" | "entry" | "focus" | "step"> | undefined;
    const isPhotos = () => props.node.mode === "photos";
    let root!: HTMLDivElement;

    const names = createMemo(() => props.node.lists.join("\n"));
    const listing = createMemo(
        on(names, () => {
            const made = new Listing(view.files, [...props.node.lists], (folder) => void own?.reload(folder));
            onCleanup(() => made.dispose());
            return made;
        }),
    );
    createEffect(on(names, () => void own?.reload(), { defer: true }));
    createEffect(
        on(
            () => props.node.folder,
            (folder) => {
                listing().keep(folder);
                setSelection([]);
            },
            { defer: true },
        ),
    );

    // What the panel has chosen waits until it's listed
    let waiting: { paths: string[]; rename: boolean } | undefined;
    const choose = () => {
        if (!waiting?.paths.every((path) => listing().ref(path))) return;
        const { paths, rename } = waiting;
        waiting = undefined;
        setSelection(paths);
        if (rename) own?.rename(paths[0]);
        else own?.focus();
    };
    createEffect(
        on(
            () => [props.node.chosen.join("\n"), props.node.renaming, props.node.folder] as const,
            ([chosen, rename]) => {
                waiting = chosen ? { paths: chosen.split("\n"), rename } : undefined;
                queueMicrotask(choose);
            },
        ),
    );
    const [about, setAbout] = createSignal<ReturnType<Listing["about"]>>({ looking: false, notes: [], failed: [] });
    let told = "";
    const tellTotal = (from: Listing, entries: Entry[]) => {
        if (props.node.onKnown === null) return;
        const { looking, ...rest } = from.about(props.node.folder);
        const years = entries.flatMap(({ when }) => (when === undefined ? [] : [new Date(when).getUTCFullYear()]));
        const size = entries.reduce((sum, own) => sum + (own.size ?? 0), 0);
        const total = { count: entries.length, size, years: [...new Set(years)].sort((a, b) => b - a), ...rest, whole: !looking };
        if (told === (told = JSON.stringify(total))) return;
        view.act(props.node.onKnown, total);
    };
    const list = async (folder: string) => {
        let [from, entries] = [listing(), [] as Entry[]];
        // Other lists may be shown by the time it's known what's in these
        while ((entries = await from.list(folder)) && from !== listing()) from = listing();
        if (folder === props.node.folder) {
            setAbout(from.about(folder));
            tellTotal(from, entries);
        }
        // The one that's shown may not be what it was
        const now = untrack(look) && entries.find(({ path }) => path === untrack(look)!.path);
        if (now) setLook(now);
        setTimeout(choose);
        return entries;
    };

    const ref = (path: string) => listing().ref(path);
    const chosen = () => selection().map(ref).filter((file) => file !== undefined);
    if (props.node.key) {
        view.chosen.set(props.node.key, chosen);
        onCleanup(() => view.chosen.get(props.node.key) === chosen && view.chosen.delete(props.node.key));
    }
    createEffect(on(() => selection().length, (count) => view.act(props.node.onCount, count), { defer: true }));
    createEffect(on(() => props.node.choosing, (now) => now || setSelection([]), { defer: true }));

    // ---------- photos ----------
    const [photos, setPhotos] = createSignal<Entry[]>();
    const [why, setWhy] = createSignal("");
    let grid: PhotosRef | undefined;
    const loadPhotos = async () => {
        try {
            const all = inOrder(await list(props.node.folder));
            // What went isn't chosen anymore
            const there = new Set(all.map(({ path }) => path));
            batch(() => {
                setWhy("");
                setPhotos(all);
                if (selection().some((path) => !there.has(path))) setSelection((paths) => paths.filter((path) => there.has(path)));
            });
        } catch (error) {
            setWhy((error as Error).message);
        }
    };
    createEffect(
        on(isPhotos, (is) => {
            if (!is) return;
            own = { reload: loadPhotos, rename: () => {}, entry: (path) => photos()?.find((own) => own.path === path), focus: () => grid?.focus(), step: () => {} };
            void loadPhotos();
        }),
    );
    createEffect(
        on(
            () => props.node.chosenTag,
            (tag) => tag && setSelection((photos() ?? []).map(({ path }) => path).filter((path) => listing().tags(path).includes(tag))),
            { defer: true },
        ),
    );
    createEffect(on(() => props.node.year, (year) => year && grid?.year(year), { defer: true }));
    /** The one that the menu is about, when it isn't those that are chosen. */
    const [aimed, setAimed] = createSignal<string>();
    const chooseAimed = () => setSelection((paths) => [...paths, aimed()!]);
    const aimedAt = () => (aimed() === undefined ? selection() : [aimed()!]);
    const small = (entry: Entry, signal: AbortSignal) => {
        const { list, path } = ref(entry.path) ?? {};
        return list ? view.small(`${props.node.squares[props.node.lists.indexOf(list)]}/${path}`, `${entry.modified} ${entry.size}`, signal) : Promise.resolve(null);
    };
    createEffect(on(() => (props.node.onChoose === null ? "" : JSON.stringify(chosen())), (files) => files && view.act(props.node.onChoose, JSON.parse(files)), { defer: true }));
    const source = () => props.node.lists[0] ?? "";
    /** Its path in the view, if it's in it. */
    const pathOf = (file: Ref) => {
        const at = props.node.lists.indexOf(file.list);
        return at < 0 ? [] : [props.node.lists.length > 1 ? `${at}/${file.path}` : file.path];
    };

    /** What can be done with what's chosen, or what the menu is about. */
    const about_ = () => aimedAt().map(ref).filter((file) => file !== undefined);
    const menuOfChosen = (): Node[] => {
        const [first, second] = about_();
        const slot = !first ? "spaceMenu" : second ? "severalMenu" : first.kind === "folder" ? "folderMenu" : "fileMenu";
        const all = (tag: string) => aimedAt().every((path) => listing().tags(path).includes(tag));
        const items = props.node[slot].filter((item: Node) => (!item.tag || all(item.tag) !== item.untagged) && (!item.chooses || aimed() !== undefined));
        return items.map((item: Node) => (item.chooses ? { ...item, onClick: chooseAimed } : item));
    };
    /** Does what a menu says that these keys do. The browser has a cut, a copy and a paste of its own. */
    const menuKey = (event: KeyboardEvent) => {
        const key = event.key.toUpperCase();
        if (!mod(event) || event.altKey || "XCV".includes(key)) return false;
        const keys = `Mod+${event.shiftKey ? "Shift+" : ""}${key}`;
        const items: Node[] = [...menuOfChosen(), ...props.node.spaceMenu];
        const item = items.find((item) => item.keybind === keys && !item.disabled);
        if (item) view.act(item.onClick, chosen());
        return !!item;
    };

    const openMenu = (event: MouseEvent, entry: PaperFileViewEntry | null) => {
        setAimed(isPhotos() && entry && !selection().includes(entry.path) ? entry.path : undefined);
        // One that opens it does what a press on it does
        const opens = (item: Node) => entry && JSON.stringify(item.onClick) === JSON.stringify(props.node.onOpen);
        const items = () =>
            (entry ? menuOfChosen() : (props.node.spaceMenu as Node[])).filter((item) => !item.hidden).map((item) => (opens(item) ? { ...item, onClick: () => open(entry!) } : item));
        const title = () => {
            const count = aimedAt().length;
            if (!entry) return "";
            if (count > 1) return say("paperui", isPhotos() ? "files.chosen" : "files.items", { count });
            return isPhotos() ? longDate((entry as Entry).when ?? 0) : entry.name;
        };
        if (items().length) setMenu({ x: event.clientX, y: event.clientY, items, title: title() });
    };

    // ---------- the keys that the view itself has no use for ----------
    const mine = (event: Event) => !event.defaultPrevented && !elsewhere(event.target, root);
    const onKey = (event: KeyboardEvent) => {
        if (!mine(event)) return;
        if (menuKey(event)) return event.preventDefault();
        const up = (event.key === "ArrowUp" && (mod(event) || event.altKey)) || (event.key === "Backspace" && !event.metaKey && !event.ctrlKey);
        const undo = mod(event) && !event.shiftKey && event.key.toLowerCase() === "z";
        if (!up && !undo) return;
        event.preventDefault();
        view.act(up ? props.node.onUp : props.node.onUndo);
    };
    const onClipboard = (event: ClipboardEvent) => {
        if (!mine(event)) return;
        if (event.type === "paste") {
            const files = [...(event.clipboardData?.files ?? [])].map((file) => ({ file, path: file.name }));
            if (files.length) view.act(props.node.onPut, { folder: props.node.folder, offered: view.files.offer({ files, folders: [] }) });
            else view.act(props.node.onPaste);
            return event.preventDefault();
        }
        if (!selection().length || !document.getSelection()?.isCollapsed) return;
        // So that what's copied somewhere else after this is what a paste there gives
        event.clipboardData?.setData("text/plain", chosen().map(({ path }) => path.slice(path.lastIndexOf("/") + 1)).join("\n"));
        event.preventDefault();
        view.act(event.type === "cut" ? props.node.onCut : props.node.onCopy, chosen());
    };
    onMount(() => {
        // The keys work without a click first, once what was here before has let go of them
        setTimeout(() => document.activeElement === document.body && own?.focus());
        window.addEventListener("keydown", onKey);
        for (const kind of ["copy", "cut", "paste"] as const) document.addEventListener(kind, onClipboard);
    });
    onCleanup(() => {
        window.removeEventListener("keydown", onKey);
        for (const kind of ["copy", "cut", "paste"] as const) document.removeEventListener(kind, onClipboard);
    });

    const on_ = <T,>(name: string, value: (given: T) => unknown) => (props.node[name] === null ? undefined : (given: T) => view.act(props.node[name], value(given)));
    // ---------- a file that's shown over the page ----------
    const [look, setLook] = createSignal<PaperFileViewEntry>();
    const open = (entry: PaperFileViewEntry) => {
        const file = ref(entry.path);
        if (file?.kind === "file" && props.node.sources.length) setLook(entry);
        view.act(props.node.onOpen, file);
    };
    // The arrows go through the files under it
    createEffect(
        on(selection, ([path], before) => {
            const entry = path && before && look() && own?.entry(path);
            if (entry && entry.kind === "file") open(entry);
        }),
    );
    const place = (entry?: PaperFileViewEntry) => {
        const folders = entry?.path.split("/").slice(props.node.lists.length > 1 ? 1 : 0, -1) ?? [];
        return entry?.where ?? [props.node.top, ...folders].filter(Boolean).join(" › ");
    };
    const address = (entry: PaperFileViewEntry, of: "sources" | "facts") => {
        const file = ref(entry.path);
        const from = file && props.node[of][props.node.lists.indexOf(file.list)];
        return from && `${from}/${file.path}`;
    };
    const drawn = () => (look() ? listing().drawn(look()!.path) : undefined);
    const step = (by: 1 | -1) => {
        if (!isPhotos()) return own?.step(by);
        const next = grid?.step(by);
        if (next && next.path !== look()?.path) open(next);
    };
    const shown = () => [ref(look()?.path ?? "")].filter((file) => file !== undefined);
    const empty = () => (about().looking ? <PaperLoader loaderStatus="indeterminate" label={about().notes[0]} /> : props.node.empty.length ? props.draw(props.node.empty) : undefined);

    const PhotosHere = () => (
        <Show
            when={photos()?.length}
            fallback={
                <PaperFlex flex align="center" justify="center">
                    <Show when={!why()} fallback={<PaperEmptyState icon="error" title={say("paperui", "files.openFailed")} description={why()} />}>
                        {photos() && empty()}
                    </Show>
                </PaperFlex>
            }
        >
            <Photos
                ref={(made) => (grid = made)}
                label={props.node.label}
                photos={photos()!}
                headings={props.node.headings}
                choosing={props.node.choosing || selection().length > 0}
                chosen={selection()}
                onChoose={(paths) => {
                    // The panel lets go of choosing when it hears that none are
                    if (!paths.length && !selection().length) view.act(props.node.onCount, 0);
                    setSelection(paths);
                }}
                onOpen={open}
                onDelete={() => view.act(props.node.onDelete, chosen())}
                onMenu={openMenu}
                small={small}
            />
        </Show>
    );

    return (
        <div ref={root} class="files" onDragStart={() => (view.dragged = chosen())}>
            <Show when={!isPhotos()} fallback={<PhotosHere />}>
                <PaperFileView
                    ref={(made) => (own = made)}
                    aria-label={props.node.label}
                    source={source()}
                    folder={props.node.folder}
                    list={list}
                    mode={props.node.mode}
                    sort={{ key: props.node.sort.by, dir: props.node.sort.down ? -1 : 1 }}
                    onSortChange={({ key, dir }) => view.act(props.node.onSort, { by: key, down: dir < 0 })}
                    flat={props.node.flat}
                    dateLabel={props.node.dateLabel || undefined}
                    faded={props.node.faded.flatMap(pathOf)}
                    selection={selection()}
                    onSelectionChange={(paths) => {
                        waiting = undefined;
                        setSelection(paths);
                    }}
                    onOpen={open}
                    onQuickLook={open}
                    thumbnail={async (entry, { signal }) => {
                        const name = listing().picture(entry.path);
                        return name ? view.small(`${name}`, `${entry.modified} ${entry.size}`, signal) : null;
                    }}
                    onRename={props.node.onRename === null ? undefined : (entry, name) => view.act(props.node.onRename, { file: ref(entry.path), name })}
                    onDelete={on_("onDelete", (entries: PaperFileViewEntry[]) => entries.map((entry) => ref(entry.path)))}
                    onDrop={on_("onPut", (drop: PaperFileViewDrop) => put(view, drop))}
                    dropRule={(drag, _folder, asked) => asked ?? (drag.from === source() ? "move" : "copy")}
                    onContextMenu={openMenu}
                    empty={empty()}
                />
            </Show>
            <Show when={props.node.onKnown === null && about().notes.length + about().failed.length && !(isPhotos() && !photos()?.length)}>
                <div class="notes" role="status">
                    <For each={[...about().failed, ...about().notes]}>{(note) => <PaperText preset="caption">{note}</PaperText>}</For>
                </div>
            </Show>
            <Look
                view={view}
                entry={look()}
                file={drawn() ?? (look() && address(look()!, "sources"))}
                isDrawn={!!drawn()}
                facts={look() && address(look()!, "facts")}
                where={place(look())}
                own={look() && ref(look()!.path)}
                onSave={props.node.onSave}
                onStep={step}
                onClose={() => {
                    setLook();
                    own?.focus();
                }}
            >
                {props.draw(props.node.fileTools, shown)}
            </Look>
            <PaperContextMenu open={!!menu()} target={menu() ?? null} onClose={() => {
                    setMenu();
                    // What was pressed in it is still about that one
                    setTimeout(() => setAimed());
                }}>
                <Show when={menu()}>
                    {(menu) => (
                        <>
                            <Show when={menu().title}>
                                <PaperContextMenuHeader>{menu().title}</PaperContextMenuHeader>
                            </Show>
                            {props.draw(menu().items(), about_)}
                        </>
                    )}
                </Show>
            </PaperContextMenu>
        </div>
    );
}

/** The bar over files. The bar over the panel says the way to them, so it's only here to let files go on, or in a dialog. */
export function FileBar(props: { view: View; node: Node; children: JSX.Element }) {
    const { view } = props;
    const items = () => props.node.items as { value: string; label: string }[];
    const last = () => items().at(-1)?.value;
    const go = (value: string) => value !== last() && view.act(props.node.onNavigate, value);
    const target = dropTarget(view, () => props.node.onPut, () => [props.node.list], go);
    const hasWay = () => items().length > 0 && (props.node.named || (props.node.onPut !== null && target.dragging()));
    const mode = (mode: "icons" | "list", symbol: string) => {
        const words = say("paperui", `files.${mode}`);
        const on = () => props.node.mode === mode;
        return (
            <PaperButton icon size="small" variant={on() ? undefined : "text"} aria-pressed={on()} aria-label={words} title={words} onClick={() => view.act(props.node.onMode, mode)}>
                <PaperIcon symbol={symbol} />
            </PaperButton>
        );
    };
    return (
        <div class="file-bar" classList={{ [props.node.row]: true, top: items().length === 1, "of-photos": props.node.photos }} data-key={props.node.key || undefined}>
            <Show when={hasWay()}>
                <PaperButton class="up" icon variant="text" size="small" title={say("paperui", "files.up")} aria-label={say("paperui", "files.up")} onClick={() => go(items().at(-2)!.value)}>
                    <PaperIcon symbol="chevron_left" />
                </PaperButton>
                <nav aria-label={say("paperui", "files.path")}>
                    <Index each={items()}>
                        {(crumb, at) => (
                            <>
                                <Show when={at}>
                                    <PaperIcon symbol="chevron_right" tint="text-faint" />
                                </Show>
                                <PaperButton
                                    variant="text"
                                    size="small"
                                    classList={{ current: crumb().value === last(), dropHere: target.isOver(crumb().value, props.node.list) }}
                                    aria-current={crumb().value === last() ? "location" : undefined}
                                    onClick={() => go(crumb().value)}
                                    {...target.handlers(crumb().value, props.node.list)}
                                >
                                    <span>{crumb().label}</span>
                                </PaperButton>
                            </>
                        )}
                    </Index>
                </nav>
                <PaperText preset="label" truncate class="here">
                    {items().at(-1)?.label}
                </PaperText>
            </Show>
            <Show when={props.node.onMode !== null}>
                <div class="modes" classList={{ alone: !hasWay() }} role="group" aria-label={say("paperui", "files.view")}>
                    {mode("icons", "grid_view")}
                    {mode("list", "view_list")}
                </div>
            </Show>
            {props.children}
        </div>
    );
}

/** What a shortcut is called on this computer. A panel writes "Mod+C". */
export function shortcut(keys: string): string {
    if (mac) return keys === "Delete" ? "⌘⌫" : keys.replace("Mod+Shift+", "⇧⌘").replace("Mod+", "⌘").replace("Enter", "↩");
    return keys === "Delete" || keys === "Enter" ? say("paperui", `keys.${keys}`) : keys.replace("Mod", "Ctrl").replace("Shift", say("paperui", "keys.Shift"));
}
