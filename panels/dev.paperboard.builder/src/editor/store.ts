// The open site's editing state, in one place: the canvas, the library and
// the inspector all read and change it through here. A change is a pure
// function from lib/document.ts, of one page or of the whole site; it shows
// at once and saves in order, and a save that fails puts the last saved site
// back. A load waits for the saves made before it, so a site read again has
// every change made to it. A preview (a color being dragged) shows without
// saving until it is applied or dropped. A value renamed goes to the service
// with the save of the site that renamed it, so what Blocks set it to moves
// with it. A change drops any read already out, which would answer from
// before it.
import { batch, createEffect, createMemo, createRoot, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js";
import { SerialQueue, type KeyedState } from "@mileniumhq/paperapi";
import { createLatest, createSavedValue, createStateSignal, keepUnchanged, showError } from "@mileniumhq/paperui/headless";
import type { PageDocument, PageStyle, SiteDocument, SitePage, ValueData } from "../lib/contract";
import { changePage, findNode, findPage, renameValue } from "../lib/document";
import { t } from "../lang";

/** A value of a page renamed, from its old name to its new one. */
export interface Rename {
    page: string;
    from: string;
    to: string;
}

/** A change of one page's document. */
export type PageChange = (doc: PageDocument) => PageDocument;
/** A change of the whole site: its look, or its pages. */
export type SiteChange = (site: SiteDocument) => SiteDocument;

/**
 * What is being dragged: a component from the library, or a node already on
 * the page. `from` is what it was picked up from (the library's card, or the
 * node's box), and `at` where the pointer was then: the canvas lifts it out
 * of there, holds it by that point, and puts it back there when it's let go
 * nowhere. `pointer` is the pointer that carries it; no other one moves or
 * drops it.
 */
export type Drag = ({ kind: "new"; type: string } | { kind: "move"; id: string }) & { from: Element; at: { x: number; y: number }; pointer: number };

/** The part of the open site's service the editor uses (see ./client.ts), bound to the site. */
export interface EditorService {
    loadSite(): Promise<SiteDocument>;
    saveSite(input: { document: SiteDocument; renamed?: Rename[] }): Promise<void>;
    /** hears that the saved site may have changed, here or in another window */
    onChanged(listener: () => void): () => void;
    /** each page's values, by page id */
    values: KeyedState<Record<string, ValueData>>;
}

export interface Editor {
    /** the site's document as it shows now, saved or saving; undefined while it loads or failed to */
    site: Accessor<SiteDocument | undefined>;
    /** why the site couldn't load, or undefined; shown in place, with `reload` to try again */
    loadError: Accessor<unknown>;
    /** Loads the site's document again. */
    reload(): void;
    /** the open page's id; once the site has loaded, always one of its pages */
    page: Accessor<string | undefined>;
    /** Opens one of the site's pages by id. */
    open(id: string): void;
    /** the open page as it shows now; undefined while the site loads */
    document: Accessor<SitePage | undefined>;
    /** the site's look as it shows now */
    style: Accessor<PageStyle | undefined>;
    /**
     * Changes the open page: `change` is a pure lib/document.ts function of
     * its document as it shows now. Saved as `applySite` saves. Throws when
     * the site hasn't loaded, or what `change` throws.
     */
    apply(change: PageChange): void;
    /**
     * Changes the site: `change` is a pure function of it as it shows now.
     * The result shows at once and is saved after the saves before it; a
     * failed save shows an error and puts the last saved site back. Throws
     * when the site hasn't loaded, or what `change` throws.
     */
    applySite(change: SiteChange): void;
    /**
     * Renames the open page's value `from` to `to`, everywhere the page
     * names it, as `apply` does; what Blocks set it to keeps with it. Throws
     * when `to` is blank or taken.
     */
    renameValue(from: string, to: string): void;
    /** a change is saving or waiting to: leaving now would lose it */
    unsaved: Accessor<boolean>;
    /** Resolves once no save is left: those made so far, and any made while it waits. */
    settled(): Promise<void>;
    /**
     * Shows `change` of the saved site without saving it, over any preview
     * before it: what a drag shows before it is let go. `apply` replaces it,
     * and it goes when `discard` is called with the same `owner`. Throws
     * when the site hasn't loaded, or what `change` throws. Use
     * createPreview, which drops its own when its owner goes.
     */
    preview(owner: object, change: SiteChange): void;
    /** Drops the preview `owner` shows, if it is still the one shown. */
    discard(owner: object): void;
    /** the selected node's id; cleared by itself once the open page no longer has it */
    selected: Accessor<string | undefined>;
    /** Selects a node of the open page by id, or nothing. */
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

/** Makes the editor of one site. Call it in a component or root, which owns it. */
export function createEditor(service: EditorService): Editor {
    const queue = new SerialQueue().run;
    const [stored, store] = createStateSignal<SiteDocument | undefined>(undefined);
    const [loadError, setLoadError] = createSignal<unknown>();
    const loads = createLatest();

    // the renames not saved yet, each with the change that made it: a save
    // sends those up to its own, and they go once it lands. When a save
    // fails, a newer one waiting carries them (its site has them); with
    // none, the site is back on what is saved, so they were never made
    let changes = 0;
    const changeOf = new WeakMap<SiteDocument, number>();
    let renames: (Rename & { change: number })[] = [];
    const saved = createSavedValue(
        () => stored() as SiteDocument,
        async (next: SiteDocument) => {
            const upTo = changeOf.get(next) ?? changes;
            const renamed = renames.filter((rename) => rename.change <= upTo).map(({ page, from, to }) => ({ page, from, to }));
            try {
                await service.saveSite({ document: next, ...(renamed.length ? { renamed } : {}) });
            } catch (err) {
                // decided as it fails, before the site goes back: no newer change, so none carries them
                if (changes === upTo) renames = renames.filter((rename) => rename.change > upTo);
                throw err;
            }
            renames = renames.filter((rename) => rename.change > upTo);
            store(next);
        },
        { queue },
    );
    /** the newest save, until it lands or fails: what a load waits for */
    let lastSave: Promise<void> | undefined;

    function load(): void {
        const current = loads();
        setLoadError(undefined);
        // after the site's own saves: a load reads its last change
        Promise.resolve(lastSave)
            .then(() => service.loadSite())
            .then(
                (doc) => {
                    if (current()) store(keepUnchanged(untrack(stored), doc));
                },
                (err: unknown) => {
                    if (current()) setLoadError(err);
                },
            );
    }
    load();

    // another window saved the site, or the connection came back: read it again, unless a change here is still saving (its save wins)
    onCleanup(
        service.onChanged(() => {
            if (!untrack(saved.saving)) load();
        }),
    );

    /** a change shown and not saved, and who shows it */
    const [draft, setDraft] = createSignal<{ owner: object; base: SiteDocument; doc: SiteDocument }>();
    // a preview shows only over the site it was made from: one that went back (a failed save) or was read again drops it
    const site = createMemo(() => {
        if (stored() === undefined) return undefined;
        const shown = saved.value();
        const preview = draft();
        return preview && preview.base === shown ? preview.doc : shown;
    });

    // the page asked for, and where the open page last was: when it goes
    // (deleted here or in another window), the one beside it opens
    const [chosen, setChosen] = createSignal<string>();
    let openAt = 0;
    const page = createMemo(() => {
        const pages = site()?.pages;
        if (!pages) return undefined;
        const at = pages.findIndex((p) => p.id === chosen());
        if (at >= 0) {
            openAt = at;
            return pages[at].id;
        }
        return pages[Math.min(openAt, pages.length - 1)].id;
    });
    const document = createMemo(() => {
        const id = page();
        const now = site();
        return id === undefined || !now ? undefined : findPage(now, id);
    });

    /** saves made and not yet landed or failed */
    const [pending, setPending] = createSignal(0);

    const [selectedId, setSelectedId] = createSignal<string>();
    const selected = createMemo(() => {
        const id = selectedId();
        const doc = document();
        return id !== undefined && doc && findNode(doc, id) ? id : undefined;
    });
    // a node that went (removed, or a stack that dissolved) stays unselected if it comes back
    createEffect(on(selected, (id) => id === undefined && setSelectedId(undefined), { defer: true }));
    // another page has nothing of this one's selected
    createEffect(on(page, () => setSelectedId(undefined), { defer: true }));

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

    /** the site as saved or saving; throws before it has loaded */
    const base = () => {
        if (untrack(stored) === undefined) throw new Error("The site hasn't loaded yet");
        return untrack(saved.value);
    };
    /** the open page's id; throws before the site has loaded */
    const openPage = () => {
        const id = untrack(page);
        if (id === undefined) throw new Error("The site hasn't loaded yet");
        return id;
    };

    function applySite(change: SiteChange, renamed?: Omit<Rename, "page"> & { page: string }): void {
        const before = base();
        const next = change(before);
        batch(() => {
            setDraft(undefined);
            if (next === before) return;
            // a read already out answers from before this change: the site's own save wins over it
            loads.cancel();
            setPending((count) => count + 1);
            const change = ++changes;
            changeOf.set(next, change);
            if (renamed) renames.push({ ...renamed, change });
            const done: Promise<void> = saved
                .set(next)
                .catch((err: unknown) => void showError(t("editor.saveFailed"), err))
                .finally(() => {
                    setPending((count) => count - 1);
                    if (lastSave === done) lastSave = undefined;
                });
            lastSave = done;
        });
    }

    return {
        site,
        loadError,
        reload: load,
        page,
        open: (id) => setChosen(id),
        document,
        style: () => site()?.style,
        apply: (change) => {
            const id = openPage();
            applySite((now) => changePage(now, id, change));
        },
        applySite: (change) => applySite(change),
        renameValue: (from, to) => {
            const id = openPage();
            applySite((now) => changePage(now, id, (doc) => renameValue(doc, from, to)), { page: id, from, to });
        },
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
            const before = base();
            setDraft({ owner, base: before, doc: change(before) });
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
 * A preview owned by the calling component: `show` shows a change of the
 * open page without saving it, `showSite` one of the site, `drop` takes it
 * away, and it goes by itself when the component does. Call it in a
 * component.
 */
export function createPreview(editor: Editor): { show(change: PageChange): void; showSite(change: SiteChange): void; drop(): void } {
    const owner = {};
    onCleanup(() => editor.discard(owner));
    return {
        show: (change) => {
            const id = editor.page();
            if (id === undefined) throw new Error("The site hasn't loaded yet");
            editor.preview(owner, (site) => changePage(site, id, change));
        },
        showSite: (change) => editor.preview(owner, change),
        drop: () => editor.discard(owner),
    };
}
