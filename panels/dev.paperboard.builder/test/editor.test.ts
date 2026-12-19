// The editor store's saves: a change of a page or of the site shows at once,
// saves run in the order they were made, each naming the save it was made
// from, a failed save puts the last saved site back and says so and calls
// off its renames, a save behind another window's (refused, or known to be)
// is dropped with those behind it and the site read again, a site read again that fails stays shown, a late load
// from before a change is dropped, an editor opened again reads after the
// saves of the one closed, a deleted page gives way to the one beside it and
// a moved one stays open, a preview shows without saving, and changes undo
// and redo: typing in one field as one change, a value's rename back, and
// none once the site changed under them.
import { afterEach, describe, expect, it, mock, setSystemTime } from "bun:test";
import { createEffect, createRoot, createSignal, on, type Accessor } from "solid-js";
import { SerialQueue, type KeyedState } from "@mileniumhq/paperapi";
import * as headless from "@mileniumhq/paperui/headless";
import { DEFAULT_STYLE, type PageDocument, type SiteDocument, type ValueData } from "../src/lib/contract";

// PaperUI's real save, read and state helpers; only its toasts are caught here
const [errors, setErrors] = createSignal<string[]>([]);
const [toasts, setToasts] = createSignal<string[]>([]);
mock.module("@mileniumhq/paperui/headless", () => ({
    ...headless,
    showError: (title: string) => {
        setErrors((shown) => [...shown, title]);
        return "";
    },
    showToast: ({ title }: { title: string }) => {
        setToasts((shown) => [...shown, title]);
        return "";
    },
}));
const { createEditor, MERGE_PAUSE_MS } = await import("../src/editor/store");
const { addPage, createDocument, createNode, createPage, insertNode, removeNode, removePage } = await import("../src/lib/document");

/** A call the service has been asked, held open until the test answers it. */
interface Held<I, O> {
    input: I;
    answer: Promise<O>;
    resolve(value: O): void;
    reject(err: unknown): void;
}

/** The calls of one kind, in the order they were made; `next()` waits for the next one. */
function calls<I, O>() {
    const made: Held<I, O>[] = [];
    const waiting: ((call: Held<I, O>) => void)[] = [];
    let taken = 0;
    return {
        made,
        call(input: I): Promise<O> {
            let resolve!: (value: O) => void;
            let reject!: (err: unknown) => void;
            const answer = new Promise<O>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            const held = { input, answer, resolve, reject };
            made.push(held);
            waiting.shift()?.(held);
            return answer;
        },
        next(): Promise<Held<I, O>> {
            const index = taken++;
            return index < made.length ? Promise.resolve(made[index]) : new Promise((resolve) => waiting.push(resolve));
        },
    };
}

/**
 * A service whose every load and save waits until the test answers it. It
 * counts the site's saves as the real one does with `edited`: a load answers
 * the save the site is at, a save that lands moves it on, and the sites list
 * (`edited`) says so. A save answered `"refused"` is one the service turned
 * down because the site was saved since.
 */
function service() {
    const loads = calls<void, SiteDocument>();
    const saves = calls<{ document: SiteDocument; base: number; renamed?: { page: string; from: string; to: string }[] }, "refused" | void>();
    const values: KeyedState<Record<string, ValueData>> = {
        read: async () => undefined,
        readAll: async () => ({}),
        follow: () => () => () => {},
    };
    let at = 1;
    const [edited, setEdited] = createSignal(at);
    const [away, setAway] = createSignal(false);
    return {
        loads,
        saves,
        /** another window saved: the sites list says the site moved on */
        changed: () => setEdited(++at),
        /** the computer can't be reached, or can again */
        setAway,
        api: {
            loadSite: async () => {
                // read as it is asked, as the real one does
                const edited = at;
                return { document: await loads.call(), edited };
            },
            saveSite: async (input: { document: SiteDocument; base: number; renamed?: { page: string; from: string; to: string }[] }) => {
                if ((await saves.call(input)) === "refused") return null;
                setEdited(++at);
                return at;
            },
            edited,
            away,
            queue: new SerialQueue().run,
            values,
        },
    };
}

/** Resolves once `holds` is true. */
const until = (holds: Accessor<boolean>) =>
    new Promise<void>((resolve) =>
        createRoot((dispose) =>
            createEffect(
                on(holds, (now) => {
                    if (!now) return;
                    dispose();
                    resolve();
                }),
            ),
        ),
    );

const count = (doc: PageDocument | undefined) => doc?.root.children?.length;
/** what a saved site holds on page p1 */
const p1 = (site: SiteDocument) => site.pages.find((page) => page.id === "p1");

/** A site of two empty pages, p1 and p2. */
const twoPages = (): SiteDocument => ({
    style: { ...DEFAULT_STYLE },
    pages: [
        { id: "p1", name: "One", ...createDocument() },
        { id: "p2", name: "Two", ...createDocument() },
    ],
});

/** An editor on `s` with its site loaded, page p1 open. */
async function opened(s: ReturnType<typeof service>, run: (editor: ReturnType<typeof createEditor>) => Promise<void>) {
    await createRoot(async (dispose) => {
        const editor = createEditor(s.api);
        (await s.loads.next()).resolve(twoPages());
        await until(() => editor.document() !== undefined);
        await run(editor);
        dispose();
    });
}

describe("the editor", () => {
    it("shows a change at once and saves in order, skipping a change a newer one carries on", async () => {
        const s = service();
        await opened(s, async (editor) => {
            const a = createNode("text");
            editor.apply((doc) => insertNode(doc, a, { kind: "inside", of: doc.root.id }));
            expect(count(editor.document())).toBe(1);
            expect(editor.unsaved()).toBe(true);
            const first = await s.saves.next();
            expect(count(p1(first.input.document))).toBe(1);
            // two more changes while the first is saving: they wait, and the newer carries the older on
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "after", of: a.id }));
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "after", of: a.id }));
            expect(count(editor.document())).toBe(3);
            expect(s.saves.made).toHaveLength(1);
            first.resolve();
            const second = await s.saves.next();
            expect(count(p1(second.input.document))).toBe(3);
            second.resolve();
            await until(() => !editor.unsaved());
            expect(s.saves.made).toHaveLength(2);
            expect(count(editor.document())).toBe(3);
        });
    });

    it("puts the last saved document back when a save fails, and says so", async () => {
        const s = service();
        setErrors([]);
        await opened(s, async (editor) => {
            const a = createNode("text");
            editor.apply((doc) => insertNode(doc, a, { kind: "inside", of: doc.root.id }));
            (await s.saves.next()).resolve();
            await until(() => !editor.unsaved());
            editor.select(a.id);
            editor.apply((doc) => removeNode(doc, a.id));
            expect(count(editor.document())).toBe(0);
            expect(editor.selected()).toBeUndefined();
            (await s.saves.next()).reject(new Error("disk full"));
            await until(() => errors().length > 0);
            expect(count(editor.document())).toBe(1);
            expect(errors()).toHaveLength(1);
        });
    });

    it("sends a rename with the save that first carries it, until one lands", async () => {
        const s = service();
        setErrors([]);
        await opened(s, async (editor) => {
            editor.apply((doc) => ({ ...doc, values: [{ name: "Count", type: "number" }] }));
            const first = await s.saves.next();
            // renamed while the value's own save is still out: it waits for the next save
            editor.renameValue("Count", "Total");
            expect(editor.document()?.values).toEqual([{ name: "Total", type: "number" }]);
            // a newer change waits behind it, so when its save fails that one carries the rename
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
            first.resolve();
            const second = await s.saves.next();
            expect(first.input.renamed).toBeUndefined();
            expect(second.input.renamed).toEqual([{ page: "p1", from: "Count", to: "Total" }]);
            second.resolve();
            await until(() => !editor.unsaved());
            expect(errors()).toEqual([]);
        });
    });

    it("calls off a rename whose save failed with nothing after it, so a later rename sends only its own", async () => {
        const s = service();
        setErrors([]);
        await opened(s, async (editor) => {
            editor.apply((doc) => ({ ...doc, values: [{ name: "Count", type: "number" }] }));
            (await s.saves.next()).resolve();
            await until(() => !editor.unsaved());
            editor.renameValue("Count", "Total");
            (await s.saves.next()).reject(new Error("disk full"));
            await until(() => errors().length > 0);
            expect(editor.document()?.values).toEqual([{ name: "Count", type: "number" }]);
            // renamed again: Sum gets what Count held, with no Count→Total before it to empty Count
            editor.renameValue("Count", "Sum");
            const again = await s.saves.next();
            expect(again.input.renamed).toEqual([{ page: "p1", from: "Count", to: "Sum" }]);
            again.resolve();
            await until(() => !editor.unsaved());
            // deleted, and a new value made under the name the failed rename gave: nothing moves into it
            editor.apply((doc) => ({ ...doc, values: [{ name: "Total", type: "number" }] }));
            const replaced = await s.saves.next();
            expect(replaced.input.renamed).toBeUndefined();
            replaced.resolve();
            await until(() => !editor.unsaved());
        });
    });

    it("calls off a failed rename as its save fails, before the site goes back", async () => {
        const s = service();
        setErrors([]);
        await opened(s, async (editor) => {
            editor.apply((doc) => ({ ...doc, values: [{ name: "a", type: "number" }] }));
            (await s.saves.next()).resolve();
            await until(() => !editor.unsaved());
            editor.renameValue("a", "b");
            (await s.saves.next()).reject(new Error("disk full"));
            // renamed the moment the site is back on what is saved, before the failure is shown
            await until(() => !editor.unsaved());
            editor.renameValue("a", "z");
            const again = await s.saves.next();
            expect(again.input.renamed).toEqual([{ page: "p1", from: "a", to: "z" }]);
            again.resolve();
            await until(() => errors().length > 0 && !editor.unsaved());
        });
    });

    it("sends a swap's renames together and in order", async () => {
        const s = service();
        await opened(s, async (editor) => {
            editor.apply((doc) => ({ ...doc, values: [{ name: "a", type: "number" }, { name: "b", type: "number" }] }));
            const first = await s.saves.next();
            editor.renameValue("a", "tmp");
            editor.renameValue("b", "a");
            editor.renameValue("tmp", "b");
            first.resolve();
            const swap = await s.saves.next();
            expect(swap.input.renamed).toEqual([{ page: "p1", from: "a", to: "tmp" }, { page: "p1", from: "b", to: "a" }, { page: "p1", from: "tmp", to: "b" }]);
            swap.resolve();
            await until(() => !editor.unsaved());
            expect(s.saves.made).toHaveLength(2);
        });
    });

    it("drops a read that started before a change: the change stays, and saves after it", async () => {
        const s = service();
        await opened(s, async (editor) => {
            editor.reload();
            const stale = await s.loads.next();
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
            // the save waits in the site's line behind the read
            await Promise.resolve();
            expect(s.saves.made).toHaveLength(0);
            stale.resolve(twoPages());
            const save = await s.saves.next();
            expect(count(editor.document())).toBe(1);
            expect(save.input.base).toBe(1);
            expect(count(p1(save.input.document))).toBe(1);
            save.resolve();
            await until(() => !editor.unsaved());
            expect(count(editor.document())).toBe(1);
        });
    });

    it("drops a change made behind another window's save, with every change after it, and shows the site as that window left it", async () => {
        const s = service();
        setErrors([]);
        setToasts([]);
        await opened(s, async (editor) => {
            const add = () => editor.applySite((site) => addPage(site, createPage("Mine")));
            add();
            const refused = await s.saves.next();
            // the other window's save is announced while this one is out, and more changes wait behind it
            s.changed();
            add();
            add();
            await Promise.resolve();
            expect(s.loads.made).toHaveLength(1);
            refused.resolve("refused");
            // the ones behind it would be refused too: they aren't sent, and the site is read again
            const read = await s.loads.next();
            expect(s.saves.made).toHaveLength(1);
            const theirs = addPage(twoPages(), createPage("Theirs"));
            read.resolve(theirs);
            await until(() => editor.site()?.pages.at(-1)?.name === "Theirs");
            expect(editor.site()?.pages).toHaveLength(3);
            expect(editor.canUndo()).toBe(false);
            expect(errors()).toEqual([]);
            expect(toasts()).toHaveLength(1);
            // the next change is made from their save
            add();
            const next = await s.saves.next();
            expect(next.input.base).toBe(2);
            expect(next.input.document.pages.map((page) => page.name)).toEqual(["One", "Two", "Theirs", "Mine"]);
            next.resolve();
            await until(() => !editor.unsaved());
            expect(toasts()).toHaveLength(1);
        });
    });

    it("reads the site again when the sites list says it moved on during the first read", async () => {
        const s = service();
        await createRoot(async (dispose) => {
            const editor = createEditor(s.api);
            const first = await s.loads.next();
            s.changed();
            // answered from before the other window's save
            first.resolve(twoPages());
            const again = await s.loads.next();
            again.resolve(addPage(twoPages(), createPage("Theirs")));
            await until(() => editor.site()?.pages.length === 3);
            dispose();
        });
    });

    it("keeps the site shown when reading it again fails, says so, and reads it once its computer is back", async () => {
        const s = service();
        setErrors([]);
        await opened(s, async (editor) => {
            s.changed();
            s.setAway(true);
            (await s.loads.next()).reject(new Error("unreachable"));
            await until(() => errors().length > 0);
            expect(editor.loadError()).toBeUndefined();
            expect(editor.site()?.pages).toHaveLength(2);
            s.setAway(false);
            (await s.loads.next()).resolve(addPage(twoPages(), createPage("Theirs")));
            await until(() => editor.site()?.pages.length === 3);
        });
    });

    it("asks only the newest of the reads waiting in line", async () => {
        const s = service();
        await opened(s, async (editor) => {
            s.changed();
            const out = await s.loads.next();
            for (let i = 0; i < 5; i++) editor.reload();
            out.resolve(twoPages());
            const newest = await s.loads.next();
            newest.resolve(addPage(twoPages(), createPage("Theirs")));
            await until(() => editor.site()?.pages.length === 3);
            // the open one and the newest; the four between were never asked
            expect(s.loads.made).toHaveLength(3);
        });
    });

    it("reads a site opened again after the saves of its editor just closed", async () => {
        const s = service();
        let closing!: () => void;
        await createRoot(async (dispose) => {
            closing = dispose;
            const editor = createEditor(s.api);
            (await s.loads.next()).resolve(twoPages());
            await until(() => editor.document() !== undefined);
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
        });
        const saving = await s.saves.next();
        closing();
        await createRoot(async (dispose) => {
            const editor = createEditor(s.api);
            await Promise.resolve();
            // the closed editor's save is still out: the new one's read waits for it
            expect(s.loads.made).toHaveLength(1);
            saving.resolve();
            const read = await s.loads.next();
            read.resolve(saving.input.document);
            await until(() => editor.document() !== undefined);
            expect(count(editor.document())).toBe(1);
            dispose();
        });
    });

    it("keeps one page's change while another page is changed, and saves both as one site", async () => {
        const s = service();
        await opened(s, async (editor) => {
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
            const first = await s.saves.next();
            editor.open("p2");
            expect(count(editor.document())).toBe(0);
            editor.apply((doc) => insertNode(doc, createNode("card"), { kind: "inside", of: doc.root.id }));
            first.resolve();
            const second = await s.saves.next();
            expect(second.input.document.pages.map(count)).toEqual([1, 1]);
            second.resolve();
            await until(() => !editor.unsaved());
            editor.open("p1");
            expect(count(editor.document())).toBe(1);
        });
    });

    it("opens the page beside one that goes, here or from another window", async () => {
        const s = service();
        await opened(s, async (editor) => {
            const three = createPage("Three");
            editor.applySite((site) => addPage(site, three));
            editor.open(three.id);
            expect(editor.page()).toBe(three.id);
            (await s.saves.next()).resolve();
            await until(() => !editor.unsaved());
            editor.applySite((site) => removePage(site, three.id));
            // the last page went: the one before it, now last, opens
            expect(editor.page()).toBe("p2");
            (await s.saves.next()).resolve();
            await until(() => !editor.unsaved());
            // another window deleted the open page: the one now in its place opens
            s.changed();
            const only = twoPages();
            (await s.loads.next()).resolve({ ...only, pages: [only.pages[0]] });
            await until(() => editor.page() === "p1");
            expect(editor.site()?.pages).toHaveLength(1);
        });
    });

    it("keeps the open page open when the pages move, without it ever being picked", async () => {
        const s = service();
        await opened(s, async (editor) => {
            expect(editor.page()).toBe("p1");
            editor.applySite((site) => ({ ...site, pages: [...site.pages].reverse() }));
            expect(editor.page()).toBe("p1");
            (await s.saves.next()).resolve();
            await until(() => !editor.unsaved());
        });
    });

    it("shows a preview without saving it, until it is applied or dropped", async () => {
        const s = service();
        await opened(s, async (editor) => {
            const owner = {};
            const restyle = (accent: "green" | "pink") => (site: SiteDocument) => ({ ...site, style: { ...site.style, accent } });
            editor.preview(owner, restyle("green"));
            expect(editor.style()?.accent).toBe("green");
            expect(editor.unsaved()).toBe(false);
            // someone else's drop leaves it
            editor.discard({});
            expect(editor.style()?.accent).toBe("green");
            editor.discard(owner);
            expect(editor.style()?.accent).toBe("blue");
            editor.preview(owner, restyle("green"));
            editor.applySite(restyle("pink"));
            expect(editor.style()?.accent).toBe("pink");
            const save = await s.saves.next();
            expect(save.input.document.style.accent).toBe("pink");
            save.resolve();
            await until(() => !editor.unsaved());
            expect(s.saves.made).toHaveLength(1);
        });
    });

    it("drops a preview made over a change whose save fails", async () => {
        const s = service();
        setErrors([]);
        await opened(s, async (editor) => {
            editor.apply((doc) => insertNode(doc, createNode("card"), { kind: "inside", of: doc.root.id }));
            const save = await s.saves.next();
            editor.preview({}, (site) => ({ ...site, style: { ...site.style, accent: "green" } }));
            expect(editor.document()?.root.children).toHaveLength(1);
            save.reject(new Error("disk full"));
            await until(() => !editor.unsaved());
            // the site is back on what is saved: no card, and no preview drawn over it
            expect(editor.document()?.root.children).toHaveLength(0);
            expect(editor.style()?.accent).toBe("blue");
        });
    });

    it("settles only once saves made while it waits have landed too", async () => {
        const s = service();
        await opened(s, async (editor) => {
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
            const first = await s.saves.next();
            let settled = false;
            void editor.settled().then(() => (settled = true));
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "after", of: doc.root.children![0].id }));
            first.resolve();
            const second = await s.saves.next();
            await Promise.resolve();
            expect(settled).toBe(false);
            second.resolve();
            await until(() => !editor.unsaved());
            await Promise.resolve();
            expect(settled).toBe(true);
        });
    });
});

describe("undo", () => {
    afterEach(() => setSystemTime());

    /** Answers the save out now, and waits until nothing is left saving. */
    const land = async (s: ReturnType<typeof service>, editor: ReturnType<typeof createEditor>) => {
        const save = await s.saves.next();
        save.resolve();
        await until(() => !editor.unsaved());
        return save.input;
    };
    const named = (...names: string[]) => (doc: PageDocument): PageDocument => ({ ...doc, values: names.map((name) => ({ name, type: "number" as const })) });

    it("takes a change back and makes it again, saving each, on the page it was made on", async () => {
        const s = service();
        await opened(s, async (editor) => {
            expect(editor.canUndo()).toBe(false);
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
            await land(s, editor);
            editor.open("p2");
            expect(editor.canUndo()).toBe(true);

            editor.undo();
            expect(editor.page()).toBe("p1");
            expect(count(editor.document())).toBe(0);
            expect(editor.canUndo()).toBe(false);
            expect(editor.canRedo()).toBe(true);
            expect(count(p1((await land(s, editor)).document))).toBe(0);

            editor.open("p2");
            editor.redo();
            expect(editor.page()).toBe("p1");
            expect(count(editor.document())).toBe(1);
            expect(count(p1((await land(s, editor)).document))).toBe(1);

            // a new change after an undo: what was undone can't be made again
            editor.undo();
            await land(s, editor);
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
            await land(s, editor);
            expect(editor.canRedo()).toBe(false);
            expect(editor.canUndo()).toBe(true);
        });
    });

    it("takes typing in one field back as one change; a pause or another field starts a new one", async () => {
        const s = service();
        await opened(s, async (editor) => {
            const start = Date.parse("2026-12-17T12:00:00Z");
            setSystemTime(start);
            editor.apply(named("C"), "field");
            setSystemTime(start + 100);
            editor.apply(named("Co"), "field");
            setSystemTime(start + 200);
            editor.apply(named("Count"), "field");
            // a pause, then more typing
            setSystemTime(start + 200 + MERGE_PAUSE_MS);
            editor.apply(named("Counts"), "field");
            // straight on in another field
            editor.apply(named("Counts", "Total"), "other");

            editor.undo();
            expect(editor.document()?.values.map((v) => v.name)).toEqual(["Counts"]);
            editor.undo();
            expect(editor.document()?.values.map((v) => v.name)).toEqual(["Count"]);
            editor.undo();
            expect(editor.document()?.values).toEqual([]);
            expect(editor.canUndo()).toBe(false);
            editor.redo();
            expect(editor.document()?.values.map((v) => v.name)).toEqual(["Count"]);
            // typing on in the field the redo uncovered starts a change of its own
            editor.apply(named("Counted"), "field");
            editor.undo();
            expect(editor.document()?.values.map((v) => v.name)).toEqual(["Count"]);
        });
    });

    it("keeps nothing to undo when typing ends where it began", async () => {
        const s = service();
        await opened(s, async (editor) => {
            editor.apply(named("C"), "field");
            editor.apply(named(), "field");
            expect(editor.canUndo()).toBe(false);
        });
    });

    it("renames a value back when its rename is undone, so what Blocks set follows it", async () => {
        const s = service();
        await opened(s, async (editor) => {
            editor.apply(named("Count"));
            await land(s, editor);
            editor.renameValue("Count", "Total");
            expect((await land(s, editor)).renamed).toEqual([{ page: "p1", from: "Count", to: "Total" }]);
            editor.undo();
            expect(editor.document()?.values.map((v) => v.name)).toEqual(["Count"]);
            expect((await land(s, editor)).renamed).toEqual([{ page: "p1", from: "Total", to: "Count" }]);
            editor.redo();
            expect((await land(s, editor)).renamed).toEqual([{ page: "p1", from: "Count", to: "Total" }]);
        });
    });

    it("forgets what it could undo once the site changes under it, but not when it is read again unchanged", async () => {
        const s = service();
        await opened(s, async (editor) => {
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
            const saved = (await land(s, editor)).document;
            // read again as it was saved: the history stands
            s.changed();
            (await s.loads.next()).resolve(structuredClone(saved));
            await Promise.resolve();
            expect(editor.canUndo()).toBe(true);
            // another window added a page
            s.changed();
            (await s.loads.next()).resolve(addPage(structuredClone(saved), createPage("Three")));
            await until(() => editor.site()?.pages.length === 3);
            expect(editor.canUndo()).toBe(false);
        });
    });

    it("forgets what it could undo when a save fails and the site goes back", async () => {
        const s = service();
        setErrors([]);
        await opened(s, async (editor) => {
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
            (await s.saves.next()).reject(new Error("disk full"));
            await until(() => errors().length > 0);
            expect(count(editor.document())).toBe(0);
            expect(editor.canUndo()).toBe(false);
        });
    });
});
