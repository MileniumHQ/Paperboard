// A tree of files with the open one beside it. PaperUI has both; what's in them comes from the panel.
// See native/paperui/src/files/browser.rs.
import { PaperContextMenu, PaperFileBrowser, previewMediaType, type PaperFileBrowserRef, type PaperFileContent } from "@mileniumhq/paperui";
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { whole } from "./files";
import { Listing, type Ref } from "./listing";
import type { Node } from "./tree";
import type { View } from "./view";
import { say } from "./words";
import { read, written, type Contents } from "./writing";

/** The largest file that's shown, in bytes. */
const MOST = 2 * 1024 * 1024;
const PICTURES = /\.(png|jpe?g|gif|webp)$/i;
/** How often what's open is looked at again while files change all the time. */
const AGAIN = 1000;

const words = (key: string, values?: Record<string, string>) => say("paperui", `files.browser.${key}`, values);
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** `draw` makes a menu of what it's about, and of the folder that files go to from it. */
export function FileBrowser(props: { view: View; node: Node; draw: (nodes: Node[], about: unknown[], folder: string) => JSX.Element }) {
    const { view } = props;
    let root!: HTMLDivElement;
    const stop = new AbortController();
    onCleanup(() => stop.abort());

    // ---------- the tree ----------
    let again = () => {};
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const changed = () => (waiting ??= setTimeout(() => ((waiting = undefined), again()), AGAIN));
    const names = createMemo(() => props.node.list as string);
    const listing = createMemo(() => {
        const made = new Listing(view.files, [names()], changed);
        onCleanup(() => made.dispose());
        return made;
    });
    onCleanup(() => clearTimeout(waiting));
    const list = async (folder: string) => {
        const from = listing();
        const entries = (await from.list(folder)).map(({ name, path, kind, size }) => ({ name, path, kind, size }));
        entries.sort((a, b) => (a.kind !== b.kind ? (a.kind === "folder" ? -1 : 1) : a.name.localeCompare(b.name, undefined, { sensitivity: "base" })));
        return { entries, note: from.about(folder).notes.join(" ") || undefined };
    };

    // ---------- the file that's open ----------
    /** What was read, by what the browser gives back to say which. */
    const known = new Map<string, Contents>();
    let reads = 0;
    let picture = "";
    onCleanup(() => URL.revokeObjectURL(picture));
    const [last, setLast] = createSignal("");
    const [isOpen, setOpen] = createSignal(false);
    const know = (contents: Contents) => {
        known.set(String(++reads), contents);
        return String(reads);
    };
    const open = async (path: string): Promise<PaperFileContent> => {
        if (path !== last()) known.clear();
        setLast(path);
        const name = nameOf(path);
        const row = (await listing().list(path.slice(0, Math.max(path.lastIndexOf("/"), 0)))).find((row) => row.path === path);
        if ((row?.size ?? 0) > MOST) return { kind: "unavailable", reason: words("tooLarge", { name }) };
        const bytes = await whole(view.files, `${props.node.source}/${path}`, PICTURES.test(name) ? previewMediaType(name) : "", stop.signal);
        if (PICTURES.test(name)) {
            URL.revokeObjectURL(picture);
            picture = URL.createObjectURL(bytes);
            return { kind: "preview", src: picture, type: bytes.type };
        }
        const contents = await read(bytes);
        if (!contents) return { kind: "unavailable", reason: words("notText", { name }) };
        const same = [...known].find(([, own]) => own.text === contents.text);
        return { kind: "text", text: contents.text, version: same ? (known.set(same[0], contents), same[0]) : know(contents) };
    };
    const save = async (path: string, text: string, version: string | undefined) => {
        const was = known.get(version ?? "");
        if (!was) throw new Error(words("openAgain"));
        const bytes = written(was, text);
        const { offered, done } = view.files.change([bytes, was.bytes]);
        view.tell(props.node.onSave, { file: { list: names(), path, kind: "file" }, offered });
        const why = await done;
        if (why !== undefined) throw new Error(why || words("notSaved"));
        return { version: know({ ...was, bytes, text }), message: props.node.saved };
    };

    // ---------- leaving it ----------
    let own: PaperFileBrowserRef | undefined;
    const leaving = () => own!.confirmLeave();
    createEffect(() => {
        const dirty = own?.dirty() ?? false;
        view.files.unsaved = dirty;
        view.leaving = dirty ? leaving : undefined;
    });
    onCleanup(() => {
        view.files.unsaved = false;
        if (view.leaving === leaving) view.leaving = undefined;
    });

    // The bar names the file while it's open, which only its menu tells
    onMount(() => {
        const look = () => setOpen(!!root.querySelector("header [aria-haspopup=menu]"));
        const observer = new MutationObserver(look);
        observer.observe(root, { childList: true, subtree: true });
        onCleanup(() => observer.disconnect());
    });
    const [covers, setCovers] = createSignal(false);
    onMount(() => {
        const observer = new ResizeObserver(([{ contentRect }]) => setCovers(contentRect.width < SPLIT));
        observer.observe(root);
        onCleanup(() => observer.disconnect());
    });
    view.place({ open: isOpen, title: () => nameOf(last()), canBack: covers });

    // ---------- what can be done with a file ----------
    const [menu, setMenu] = createSignal<{ x: number; y: number; items: Node[]; about: Ref[] }>();
    const onMenu = (event: MouseEvent) => {
        const target = event.target as Element;
        const tree = target.closest("[role=tree]");
        if (!tree) return;
        event.preventDefault();
        const file = listing().ref(target.closest<HTMLElement>("[data-path]")?.dataset.path ?? "");
        const items = !file ? props.node.spaceMenu : file.kind === "folder" ? props.node.folderMenu : props.node.fileMenu;
        if (items.length) setMenu({ x: event.clientX, y: event.clientY, items, about: file ? [file] : [] });
    };
    // The same menu another time closes first
    createEffect(on(names, () => setMenu(), { defer: true }));

    return (
        <div ref={root} class="browser" onContextMenu={onMenu}>
            <PaperFileBrowser
                rootLabel={props.node.rootLabel}
                list={list}
                read={open}
                write={props.node.onSave === null ? undefined : save}
                changed={(reload) => {
                    again = reload;
                    return () => (again = () => {});
                }}
                ref={(made) => (own = made)}
            />
            <Show when={menu()} keyed>
                {(menu) => (
                    <PaperContextMenu open target={menu} placement="mouse" onClose={() => setMenu()}>
                        {props.draw(menu.items, menu.about, menu.about[0]?.path ?? "")}
                    </PaperContextMenu>
                )}
            </Show>
        </div>
    );
}

/** What PaperSplit has room for both from. */
const SPLIT = 680;
