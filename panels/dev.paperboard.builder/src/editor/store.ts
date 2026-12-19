// The open site's editing state, in one place: the canvas, the library and
// the inspector all read and change it through here. A change is a pure
// function from lib/document.ts, of one page or of the whole site; it shows
// at once and saves in order, and a save that fails puts the last saved site
// back. Each save names the save of the site it was made from, and the
// service refuses it when the site was saved since (in another window):
// then that change and the ones behind it are dropped, the site is read
// again, and a toast says so. Loads and saves wait in the site's one line,
// so a site read again has every change made to it, even by an editor of
// it closed a moment ago. A preview (a color being dragged) shows without
// saving until it is applied or dropped. A value renamed goes to the service
// with the save of the site that renamed it, so what Blocks set it to moves
// with it. A change drops any read already out, which would answer from
// before it. Each change is kept, so it can be undone and redone; a run of
// changes to one field (typing in it) is kept as one. The history goes
// when the site changes under it: a save that failed, or another window.
import { batch, createEffect, createMemo, createRoot, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js";
import type { KeyedState } from "@mileniumhq/paperapi";
import { createLatest, createSavedValue, createStateSignal, sameData, showError, showToast, type SaveQueue } from "@mileniumhq/paperui/headless";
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
    /** the site's document, and the save it is at */
    loadSite(): Promise<{ document: SiteDocument; edited: number }>;
    /** saves the site made from the save `base`; the save it is at now, or null when it was saved since and nothing was kept */
    saveSite(input: { document: SiteDocument; base: number; renamed?: Rename[] }): Promise<number | null>;
    /** the save the site is at, as the sites list last said */
    edited: Accessor<number>;
    /** the site's computer can't be reached: it is read again once it can */
    away: Accessor<boolean>;
    /** the line the site's loads and saves wait in, shared by every editor of it in this window */
    queue: SaveQueue;
    /** each page's values, by page id */
    values: KeyedState<Record<string, ValueData>>;
}

/** How long a run of changes to one field may pause and still be undone as one. */
export const MERGE_PAUSE_MS = 1000;
/** How many changes are kept to undo. */
const KEPT = 100;

/** A change kept to undo: the site before and after it, and the page it was made on. */
interface Step {
    before: SiteDocument;
    after: SiteDocument;
    page: string | undefined;
    /** the values it renamed, in order */
    renamed: Rename[];
    /** what it changed, when changes to the same thing may join it */
    merge?: string;
    /** when it was last joined, for MERGE_PAUSE_MS */
    at: number;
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
     * its document as it shows now. Saved and kept to undo as `applySite`
     * does. Throws when the site hasn't loaded, or what `change` throws.
     */
    apply(change: PageChange, merge?: string): void;
    /**
     * Changes the site: `change` is a pure function of it as it shows now.
     * The result shows at once and is saved after the saves before it; a
     * failed save shows an error and puts the last saved site back. It can
     * be undone, together with the change before it when both name the same
     * `merge` (what they change, such as one field of one node) and follow
     * within MERGE_PAUSE_MS. Throws when the site hasn't loaded, or what
     * `change` throws.
     */
    applySite(change: SiteChange, merge?: string): void;
    /** there is a change to undo */
    canUndo: Accessor<boolean>;
    /** there is an undone change to make again */
    canRedo: Accessor<boolean>;
    /** Takes back the last change, saved as any change is, and opens the page it was made on. */
    undo(): void;
    /** Makes the last undone change again, and opens the page it was made on. */
    redo(): void;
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
    const queue = service.queue;
    const [stored, store] = createStateSignal<SiteDocument | undefined>(undefined);
    /** the save of the site the document shown last came from: what the next save is made from */
    const [revision, setRevision] = createSignal<number>();
    /** the site was saved elsewhere past `revision`: changes are dropped, not saved, until it is read again */
    const [behind, setBehind] = createSignal(false);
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
            // loaded before any change could be made, and moved on by each save since
            const base = untrack(revision)!;
            let edited: number | null = null;
            // known to be behind: the service would refuse it, so it isn't sent
            if (!untrack(behind) && untrack(service.edited) <= base) {
                try {
                    edited = await service.saveSite({ document: next, base, ...(renamed.length ? { renamed } : {}) });
                } catch (err) {
                    // decided as it fails, before the site goes back: no newer change, so none carries them
                    if (changes === upTo) renames = renames.filter((rename) => rename.change > upTo);
                    throw err;
                }
            }
            if (edited === null) {
                // saved elsewhere since it was read: dropped, and so is every
                // change behind it until the site, read again, shows
                setBehind(true);
                return false;
            }
            setRevision(edited);
            renames = renames.filter((rename) => rename.change > upTo);
            store(next);
        },
        { queue },
    );
    function load(): void {
        const current = loads();
        setLoadError(undefined);
        // in the site's line: after its saves, so it reads their last change.
        // One a newer read or a change replaced before its turn isn't asked
        queue(async () => (current() ? service.loadSite() : undefined)).then(
            (loaded) => {
                if (!loaded || !current()) return;
                const { document, edited } = loaded;
                // a change made since it was asked for cancels it, so every change before it was dropped, renames too
                if (untrack(behind)) {
                    renames = [];
                    showToast({ title: t("editor.savedElsewhere"), variant: "warning" });
                }
                batch(() => {
                    setBehind(false);
                    setRevision(edited);
                    store(document);
                });
            },
            (err: unknown) => {
                if (!current()) return;
                // a site already shown stays, and is read again when it moves on; only one never read shows why in its place
                if (untrack(stored) === undefined) setLoadError(err);
                else showError(t("canvas.loadFailed"), err);
            },
        );
    }
    load();

    // the site was saved past what shows here, in another window: read it
    // again once nothing here is saving (each save waiting finds it behind
    // and drops itself) and its computer can be reached. A change made
    // meanwhile cancels the read; once its save has dropped itself, the next
    // read starts. A read that failed is asked again when the computer is back
    createEffect(
        on([service.edited, revision, behind, saved.saving, service.away], ([edited, at, dropped, saving, away]) => {
            if (!saving && !away && at !== undefined && (dropped || edited > at)) load();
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

    // the page asked for, and the page open last and where it was: the open
    // page stays open wherever it moves, and when it goes (deleted here or
    // in another window) the one beside it opens
    const [chosen, setChosen] = createSignal<string>();
    let openId: string | undefined;
    let openAt = 0;
    const page = createMemo(() => {
        const pages = site()?.pages;
        if (!pages) return undefined;
        let at = pages.findIndex((p) => p.id === chosen());
        if (at < 0) at = pages.findIndex((p) => p.id === openId);
        if (at < 0) at = Math.min(openAt, pages.length - 1);
        openAt = at;
        openId = pages[at].id;
        return openId;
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

    /** Shows `next` and saves it, with the values it renames; call it in a batch. */
    function commit(next: SiteDocument, renamed: readonly Rename[]): void {
        // a read already out answers from before this change: the site's own save wins over it
        loads.cancel();
        setPending((count) => count + 1);
        const change = ++changes;
        changeOf.set(next, change);
        for (const rename of renamed) renames.push({ ...rename, change });
        expected = next;
        void saved
            .set(next)
            .catch((err: unknown) => void showError(t("editor.saveFailed"), err))
            .finally(() => setPending((count) => count - 1));
    }

    // what was done, the last one last, and what was undone, the last one undone last
    const [done, setDone] = createSignal<readonly Step[]>([]);
    const [undone, setUndone] = createSignal<readonly Step[]>([]);
    // the site the history leads to: when the site shows another (a save
    // landed shows the same site as a new object), it changed under the
    // history, which goes. So the last step done always leads to the site
    // shown, and the last undone starts from it
    let expected: SiteDocument | undefined;
    /** the step the last change made: only it is joined, never one an undo or redo uncovered */
    let joinable: Step | undefined;
    createEffect(
        on(saved.value, (now) => {
            const same = now === expected || sameData(now, expected);
            expected = now;
            if (same) return;
            batch(() => {
                setDone([]);
                setUndone([]);
            });
        }),
    );

    function applySite(change: SiteChange, merge?: string, renamed?: Rename): void {
        const before = base();
        const next = change(before);
        batch(() => {
            setDraft(undefined);
            if (next === before) return;
            const now = Date.now();
            const renames = renamed ? [renamed] : [];
            const last = untrack(done).at(-1);
            if (last && last === joinable && merge !== undefined && last.merge === merge && now - last.at < MERGE_PAUSE_MS) {
                const joined: Step = { ...last, after: next, at: now, renamed: [...last.renamed, ...renames] };
                // typed back to how it was: nothing is left to undo
                const back = sameData(joined.before, next) && !joined.renamed.length;
                joinable = back ? undefined : joined;
                setDone((steps) => (back ? steps.slice(0, -1) : [...steps.slice(0, -1), joined]));
            } else {
                const step: Step = { before, after: next, page: untrack(page), renamed: renames, merge, at: now };
                joinable = step;
                setDone((steps) => [...steps, step].slice(-KEPT));
            }
            setUndone([]);
            commit(next, renames);
        });
    }

    /** Moves the last step of `from` onto `to`: undone (`back`) it shows the site before it, redone the site after; then opens its page. */
    function travel(from: Accessor<readonly Step[]>, setFrom: typeof setDone, setTo: typeof setDone, back: boolean): void {
        const step = untrack(from).at(-1);
        if (!step) return;
        base(); // throws before the site has loaded
        const next = back ? step.before : step.after;
        // undone, each value goes back to its old name, the last renamed first
        const renamed = back ? step.renamed.map(({ page, from, to }) => ({ page, from: to, to: from })).reverse() : step.renamed;
        joinable = undefined;
        batch(() => {
            setDraft(undefined);
            setFrom((steps) => steps.slice(0, -1));
            setTo((steps) => [...steps, step]);
            commit(next, renamed);
            if (step.page !== undefined && findPage(next, step.page)) setChosen(step.page);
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
        apply: (change, merge) => {
            const id = openPage();
            applySite((now) => changePage(now, id, change), merge);
        },
        applySite: (change, merge) => applySite(change, merge),
        renameValue: (from, to) => {
            const id = openPage();
            applySite((now) => changePage(now, id, (doc) => renameValue(doc, from, to)), undefined, { page: id, from, to });
        },
        canUndo: () => done().length > 0,
        canRedo: () => undone().length > 0,
        undo: () => travel(done, setDone, setUndone, true),
        redo: () => travel(undone, setUndone, setDone, false),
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
