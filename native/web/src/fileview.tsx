// The files of a folder, and the way to it. PaperUI draws them, and what's in them comes from the panel.
import {
    createPaperFileViewDropTarget,
    formatBytes,
    PaperButton,
    PaperContextMenu,
    PaperFileView,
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
import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { lend, whole } from "./files";
import { Listing, type Ref } from "./listing";
import type { Node } from "./tree";
import type { View } from "./view";
import { lang, say } from "./words";

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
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
    /** What to get it by. */
    file?: string;
    where: string;
    onStep: (delta: 1 | -1) => void;
    onClose: () => void;
    children: JSX.Element;
}) {
    const [src, setSrc] = createSignal<string>();
    const [error, setError] = createSignal<string>();
    const kind = (entry: PaperFileViewEntry) => {
        if (entry.size === 0) return null;
        const own = previewKind(entry.name);
        return own === "video" || own === "audio" || (entry.size ?? 0) <= SHOWN ? own : null;
    };
    // What a closed one showed is let go once it has left the screen
    let letGo = () => {};
    createEffect(
        on(
            () => props.file,
            (file) => {
                if (!file) return;
                letGo();
                setSrc();
                setError();
                const { name, ...entry } = props.entry!;
                const own = kind({ name, ...entry });
                if (!own) return;
                const stop = new AbortController();
                let back = () => stop.abort();
                letGo = () => back();
                const got =
                    own === "video" || own === "audio"
                        ? lend(props.view.files, file, false)
                        : whole(props.view.files, file, previewMediaType(name), stop.signal).then((blob) => {
                              const address = URL.createObjectURL(blob);
                              return [address, () => URL.revokeObjectURL(address)] as const;
                          });
                got.then(
                    ([address, end]) => {
                        if (stop.signal.aborted) return end();
                        back = end;
                        setSrc(address);
                    },
                    (error) => stop.signal.aborted || setError(error.message),
                );
            },
        ),
    );
    onCleanup(() => letGo());
    const say_ = (key: string) => say("paperui", `files.${key}`);
    const details = (entry: PaperFileViewEntry) => [
        { label: say_("kind"), value: paperFileViewKind(entry).label },
        ...(entry.size === undefined ? [] : [{ label: say_("size"), value: formatBytes(entry.size) }]),
        ...(entry.modified === undefined ? [] : [{ label: say_("modified"), value: new Date(entry.modified).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" }) }]),
        ...(props.where ? [{ label: say_("place"), value: props.where }] : []),
    ];
    return (
        <PaperPreviewModal
            open={!!props.entry}
            name={props.entry?.name ?? ""}
            src={src()}
            error={error()}
            kind={props.entry && kind(props.entry)}
            size={props.entry?.size}
            details={props.entry && details(props.entry)}
            actions={props.children}
            onStep={props.onStep}
            onClose={props.onClose}
            onExited={() => letGo()}
        />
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
        handlers: (folder: string, list?: string) => (on() === null ? {} : target.handlers(folder, list)),
    };
}

export function FileView(props: { view: View; node: Node; draw: (nodes: Node[], about?: () => unknown) => JSX.Element }) {
    const { view } = props;
    const [selection, setSelection] = createSignal<string[]>([]);
    const [menu, setMenu] = createSignal<{ x: number; y: number; items: () => Node[] }>();
    let own: PaperFileViewRef | undefined;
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
    const [about, setAbout] = createSignal<ReturnType<Listing["about"]>>({ looking: false, notes: [] });
    const list = async (folder: string) => {
        let [from, entries] = [listing(), [] as PaperFileViewEntry[]];
        // Other lists may be shown by the time it's known what's in these
        while ((entries = await from.list(folder)) && from !== listing()) from = listing();
        if (folder === props.node.folder) setAbout(from.about(folder));
        setTimeout(choose);
        return entries;
    };

    const ref = (path: string) => listing().ref(path);
    const chosen = () => selection().map(ref).filter((file) => file !== undefined);
    createEffect(on(() => (props.node.onChoose === null ? "" : JSON.stringify(chosen())), (files) => files && view.act(props.node.onChoose, JSON.parse(files)), { defer: true }));
    const source = () => props.node.lists[0] ?? "";
    /** Its path in the view, if it's in it. */
    const pathOf = (file: Ref) => {
        const at = props.node.lists.indexOf(file.list);
        return at < 0 ? [] : [props.node.lists.length > 1 ? `${at}/${file.path}` : file.path];
    };

    /** What can be done with what's chosen. */
    const menuOfChosen = (): Node[] => {
        const [first, second] = chosen();
        const slot = !first ? "spaceMenu" : second ? "severalMenu" : first.kind === "folder" ? "folderMenu" : "fileMenu";
        const all = (tag: string) => selection().every((path) => listing().tags(path).includes(tag));
        return props.node[slot].filter((item: Node) => !item.tag || all(item.tag) !== item.untagged);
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
        const items = () => (entry ? menuOfChosen() : props.node.spaceMenu);
        if (items().length) setMenu({ x: event.clientX, y: event.clientY, items });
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
    const place = (entry?: PaperFileViewEntry) => entry?.where ?? entry?.path.split("/").slice(props.node.lists.length > 1 ? 1 : 0, -1).join("/") ?? "";
    const address = (entry: PaperFileViewEntry) => {
        const file = ref(entry.path);
        return file && `${props.node.sources[props.node.lists.indexOf(file.list)]}/${file.path}`;
    };

    return (
        <div ref={root} class="files" onDragStart={() => (view.dragged = chosen())}>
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
                empty={about().looking ? <PaperLoader loaderStatus="indeterminate" /> : props.node.empty.length ? props.draw(props.node.empty) : undefined}
            />
            <Show when={about().notes.length}>
                <div class="notes" role="status">
                    <For each={about().notes}>{(note) => <PaperText preset="caption">{note}</PaperText>}</For>
                </div>
            </Show>
            <Look
                view={view}
                entry={look()}
                file={look() && address(look()!)}
                where={place(look())}
                onStep={(delta) => own?.step(delta)}
                onClose={() => {
                    setLook();
                    own?.focus();
                }}
            >
                {props.draw(props.node.fileTools, chosen)}
            </Look>
            <PaperContextMenu open={!!menu()} target={menu() ?? null} onClose={() => setMenu()}>
                <Show when={menu()}>{(menu) => props.draw(menu().items(), chosen)}</Show>
            </PaperContextMenu>
        </div>
    );
}

export function Crumbs(props: { view: View; node: Node }) {
    const { view } = props;
    const items = () => props.node.items as { value: string; label: string }[];
    // Of a long way it's the top and the end, with one step for what's between them
    const steps = () => (items().length > 4 ? [items()[0], { value: items().at(-3)!.value, label: "…" }, ...items().slice(-2)] : items());
    const go = (value: string) => value !== items().at(-1)?.value && view.act(props.node.onNavigate, value);
    const target = dropTarget(view, () => props.node.onPut, () => [props.node.list], go);
    const isLast = (at: number) => at === steps().length - 1;
    return (
        <div class="crumbs">
            <Show when={items().at(-2)}>
                {(above) => (
                    <PaperButton class="up" icon variant="text" size="small" title={say("paperui", "files.up")} aria-label={say("paperui", "files.up")} onClick={() => go(above().value)}>
                        <PaperIcon symbol="chevron_left" />
                    </PaperButton>
                )}
            </Show>
            <nav aria-label={props.node.label}>
                <Index each={steps()}>
                    {(crumb, at) => (
                        <>
                            <Show when={at}>
                                <PaperIcon symbol="chevron_right" tint="text-faint" />
                            </Show>
                            <PaperButton
                                variant="text"
                                size="small"
                                classList={{ dropHere: target.isOver(crumb().value, props.node.list) }}
                                aria-current={isLast(at) ? "location" : undefined}
                                onClick={() => go(crumb().value)}
                                {...target.handlers(crumb().value, props.node.list)}
                            >
                                <span>{crumb().label}</span>
                            </PaperButton>
                        </>
                    )}
                </Index>
            </nav>
        </div>
    );
}

/** What a shortcut is called on this computer. A panel writes "Mod+C". */
export function shortcut(keys: string): string {
    if (mac) return keys === "Delete" ? "⌘⌫" : keys.replace("Mod+Shift+", "⇧⌘").replace("Mod+", "⌘").replace("Enter", "↩");
    return keys === "Delete" || keys === "Enter" ? say("paperui", `keys.${keys}`) : keys.replace("Mod", "Ctrl").replace("Shift", say("paperui", "keys.Shift"));
}
