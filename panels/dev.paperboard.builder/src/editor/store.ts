// The open page's editing state, in one place: the canvas, the library and
// the inspector all read and change the page through it. A change is a pure
// function from lib/document.ts; it shows at once and saves in order, and a
// save that fails puts the last saved document back. A page's load waits for
// its own saves made before it, so a page read again has every change made to it.
// A preview (a color being dragged) shows without saving until it is applied
// or dropped. A value renamed goes to the service with the save of the
// document that renamed it, so what Blocks set it to moves with it. A change
// drops any read of its page already out, which would answer from before it.
import { batch, createEffect, createMemo, createRoot, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js";
import { SerialQueue, type KeyedState } from "@mileniumhq/paperapi";
import { createLatest, createSavedValue, createStateSignal, keepUnchanged, showError, type SavedValue } from "@mileniumhq/paperui/headless";
import type { PageDocument, ValueData } from "../lib/contract";
import { findNode, renameValue } from "../lib/document";
import { t } from "../lang";

/** A value renamed, from its old name to its new one. */
export interface Rename {
    from: string;
    to: string;
}

/**
 * What is being dragged: a component from the library, or a node already on
 * the page. `from` is what it was picked up from (the library's card, or the
 * node's box), and `at` where the pointer was then: the canvas lifts it out
 * of there, holds it by that point, and puts it back there when it's let go
 * nowhere. `pointer` is the pointer that carries it; no other one moves or
 * drops it.
 */
export type Drag = ({ kind: "new"; type: string } | { kind: "move"; id: string }) & { from: Element; at: { x: number; y: number }; pointer: number };

/** The part of Builder's service client the editor uses (see ./client.ts). */
export interface EditorService {
    loadPage(input: { id: string }): Promise<PageDocument>;
    savePage(input: { id: string; document: PageDocument; renamed?: Rename[] }): Promise<void>;
    /** hears that a saved page may have changed, here or in another window */
    onChanged(listener: () => void): () => void;
    /** each page's values, by page id */
    values: KeyedState<Record<string, ValueData>>;
}

export interface Editor {
    /** the open page's id, or undefined when none is open */
    page: Accessor<string | undefined>;
    /** Opens a page by id (its document loads), or none. */
    open(id: string | undefined): void;
    /** the open page's document as it shows now, saved or saving; undefined while it loads, failed to, or none is open */
    document: Accessor<PageDocument | undefined>;
    /** why the open page couldn't load, or undefined; shown in place, with `reload` to try again */
    loadError: Accessor<unknown>;
    /** Loads the open page's document again. */
    reload(): void;
    /**
     * Changes the open page: `change` is a pure lib/document.ts function of
     * the document as it shows now. The result shows at once and is saved
     * after the saves before it; a failed save shows an error and puts the
     * last saved document back. Throws when no page is open, or what
     * `change` throws.
     */
    apply(change: (doc: PageDocument) => PageDocument): void;
    /**
     * Renames the open page's value `from` to `to`, everywhere the page
     * names it, as `apply` does; what Blocks set it to keeps with it. Throws
     * when `to` is blank or taken.
     */
    renameValue(from: string, to: string): void;
    /** a change of the open page is saving or waiting to */
    saving: Accessor<boolean>;
    /** a change of any page is saving or waiting to: leaving now would lose it */
    unsaved: Accessor<boolean>;
    /** Resolves once no save is left: those made so far, and any made while it waits. */
    settled(): Promise<void>;
    /**
     * Shows `change` of the open page's saved document without saving it,
     * over any preview before it: what a drag shows before it is let go.
     * `apply` replaces it, and it goes when another page opens or `discard`
     * is called with the same `owner`. Throws when no page is open, or what
     * `change` throws. Use createPreview, which drops its own when its
     * owner goes.
     */
    preview(owner: object, change: (doc: PageDocument) => PageDocument): void;
    /** Drops the preview `owner` shows, if it is still the one shown. */
    discard(owner: object): void;
    /** the selected node's id; cleared by itself once the document no longer has it */
    selected: Accessor<string | undefined>;
    /** Selects a node by id, or nothing. */
    select(id: string | undefined): void;
    /** what is being dragged, or undefined */
    drag: Accessor<Drag | undefined>;
    /** Starts a drag; the canvas carries it and shows where it lands. */
    startDrag(drag: Drag): void;
    /** Ends the drag, dropped or called off. */
    endDrag(): void;
    /** the open page's values as Blocks set them now, by value name; a value never set is absent */
    values: Accessor<Record<string, ValueData>>;
}

/** One opened page's document, owned by its own root so a page switched away from lets go of it. */
interface Opened {
    id: string;
    stored: Accessor<PageDocument>;
    store(doc: PageDocument): void;
    saved: SavedValue<PageDocument>;
    /** Saves `next` as SavedValue.set does, with the values it renamed. */
    save(next: PageDocument, renamed?: Rename): Promise<void>;
    dispose(): void;
}

/** Makes the editor's state. Call it in a component or root, which owns it. */
export function createEditor(service: EditorService): Editor {
    // every page's saves wait in one line, so switching pages never reorders them
    const queue = new SerialQueue().run;
    /** each page's newest save, until it lands or fails: what a load of that page waits for */
    const lastSave = new Map<string, Promise<void>>();
    const [page, setPage] = createSignal<string>();
    const [opened, setOpened] = createSignal<Opened>();
    const [loadError, setLoadError] = createSignal<unknown>();
    const loads = createLatest();
    const [selectedId, setSelectedId] = createSignal<string>();
    /** a change shown and not saved, and who shows it */
    const [draft, setDraft] = createSignal<{ owner: object; base: PageDocument; doc: PageDocument }>();

    function openDocument(id: string, doc: PageDocument): Opened {
        // a root of its own: disposed when another page opens, or the editor goes
        return createRoot((dispose) => {
            const [stored, store] = createStateSignal(doc);
            // the renames not saved yet, each with the change that made it: a
            // save sends those up to its own, and they go once it lands. When
            // a save fails, a newer one waiting carries them (its document has
            // them); with none, the page is back on what is saved, so they
            // were never made
            let changes = 0;
            const changeOf = new WeakMap<PageDocument, number>();
            let renames: (Rename & { change: number })[] = [];
            const saved = createSavedValue(stored, async (next: PageDocument) => {
                const upTo = changeOf.get(next) ?? changes;
                const renamed = renames.filter((rename) => rename.change <= upTo).map(({ from, to }) => ({ from, to }));
                try {
                    await service.savePage({ id, document: next, ...(renamed.length ? { renamed } : {}) });
                } catch (err) {
                    // decided as it fails, before the page goes back: no newer change, so none carries them
                    if (changes === upTo) renames = renames.filter((rename) => rename.change > upTo);
                    throw err;
                }
                renames = renames.filter((rename) => rename.change > upTo);
                store(next);
            }, { queue });
            const save = (next: PageDocument, renamed?: Rename) => {
                const change = ++changes;
                changeOf.set(next, change);
                if (renamed) renames.push({ ...renamed, change });
                return saved.set(next);
            };
            return { id, stored, store, saved, save, dispose };
        });
    }

    function load(id: string): void {
        const current = loads();
        setLoadError(undefined);
        // after the page's own saves: a page switched away from and back reads its last change
        Promise.resolve(lastSave.get(id))
            .then(() => service.loadPage({ id }))
            .then(
                (doc) => {
                    if (!current()) return;
                    const now = untrack(opened);
                    if (now?.id === id) now.store(keepUnchanged(untrack(now.stored), doc));
                    else setOpened(openDocument(id, doc));
                },
                (err: unknown) => {
                    if (current()) setLoadError(err);
                },
            );
    }

    createEffect(
        on(page, (id) => {
            batch(() => {
                untrack(opened)?.dispose();
                setOpened(undefined);
                setDraft(undefined);
                setLoadError(undefined);
                setSelectedId(undefined);
            });
            if (id === undefined) loads.cancel();
            else load(id);
        }),
    );

    // another window saved the page, or the connection came back: read it again, unless a change here is still saving (its save wins)
    onCleanup(
        service.onChanged(() => {
            const now = untrack(opened);
            if (now && !now.saved.saving()) load(now.id);
        }),
    );

    onCleanup(() => untrack(opened)?.dispose());

    // a preview shows only over the document it was made from: one that went back (a failed save) or was read again drops it
    const document = createMemo(() => {
        const shown = opened()?.saved.value();
        const preview = draft();
        return preview && preview.base === shown ? preview.doc : shown;
    });

    /** saves of any page made and not yet landed or failed */
    const [pending, setPending] = createSignal(0);

    const selected = createMemo(() => {
        const id = selectedId();
        const doc = document();
        return id !== undefined && doc && findNode(doc, id) ? id : undefined;
    });
    // a node that went (removed, or a stack that dissolved) stays unselected if it comes back
    createEffect(on(selected, (id) => id === undefined && setSelectedId(undefined), { defer: true }));

    const [drag, setDrag] = createSignal<Drag>();

    const [values, setValues] = createStateSignal<Record<string, ValueData>>({});
    const valueReads = createLatest();
    createEffect(
        on(page, (id) => {
            setValues({});
            if (id === undefined) return valueReads.cancel();
            const current = valueReads();
            onCleanup(service.values.follow(id)((now) => setValues(now ?? {})));
            service.values.read(id).then(
                (now) => current() && setValues(now ?? {}),
                (err: unknown) => current() && showError(t("editor.valuesFailed"), err),
            );
        }),
    );

    function apply(change: (doc: PageDocument) => PageDocument, renamed?: Rename): void {
        const now = untrack(opened);
        if (!now) throw new Error("No page is open to change");
        const before = untrack(now.saved.value);
        const next = change(before);
        batch(() => {
            setDraft(undefined);
            if (next === before) return;
            // a read already out answers from before this change: the page's own save wins over it
            loads.cancel();
            setPending((count) => count + 1);
            const done: Promise<void> = now
                .save(next, renamed)
                .catch((err: unknown) => void showError(t("editor.saveFailed"), err))
                .finally(() => {
                    setPending((count) => count - 1);
                    if (lastSave.get(now.id) === done) lastSave.delete(now.id);
                });
            lastSave.set(now.id, done);
        });
    }

    return {
        page,
        open: (id) => setPage(id),
        document,
        loadError,
        reload: () => {
            const id = untrack(page);
            if (id !== undefined) load(id);
        },
        apply: (change) => apply(change),
        renameValue: (from, to) => apply((doc) => renameValue(doc, from, to), { from, to }),
        saving: () => opened()?.saved.saving() ?? false,
        unsaved: () => pending() > 0,
        // every save, made before or while this waits
        settled: () =>
            new Promise<void>((resolve) =>
                createRoot((dispose) =>
                    createEffect(
                        on(pending, (count) => {
                            if (count > 0) return;
                            dispose();
                            resolve();
                        }),
                    ),
                ),
            ),
        preview: (owner, change) => {
            const now = untrack(opened);
            if (!now) throw new Error("No page is open to change");
            const base = untrack(now.saved.value);
            setDraft({ owner, base, doc: change(base) });
        },
        discard: (owner) => {
            if (untrack(draft)?.owner === owner) setDraft(undefined);
        },
        selected,
        select: (id) => setSelectedId(id),
        drag,
        startDrag: (next) => setDrag(next),
        endDrag: () => setDrag(undefined),
        values,
    };
}

/**
 * A preview of the open page owned by the calling component: `show` shows a
 * change without saving it, `drop` takes it away, and it goes by itself when
 * the component does. Call it in a component.
 */
export function createPreview(editor: Editor): { show(change: (doc: PageDocument) => PageDocument): void; drop(): void } {
    const owner = {};
    onCleanup(() => editor.discard(owner));
    return {
        show: (change) => editor.preview(owner, change),
        drop: () => editor.discard(owner),
    };
}
