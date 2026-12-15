// The editor store's saves: a change shows at once, saves run in the order
// they were made, a failed save puts the last saved document back and says
// so and calls off its renames, a late load of a page switched away from or
// changed since is dropped, a page switched back to reads its own last
// change, and a preview shows without saving.
import { describe, expect, it, mock } from "bun:test";
import { createEffect, createRoot, createSignal, on, type Accessor } from "solid-js";
import type { KeyedState } from "@mileniumhq/paperapi";
import * as headless from "@mileniumhq/paperui/headless";
import type { PageDocument, ValueData } from "../src/lib/contract";

// PaperUI's real save, read and state helpers; only its toast is caught here
const [errors, setErrors] = createSignal<string[]>([]);
mock.module("@mileniumhq/paperui/headless", () => ({
    ...headless,
    showError: (title: string) => {
        setErrors((shown) => [...shown, title]);
        return "";
    },
}));
const { createEditor } = await import("../src/editor/store");
const { createDocument, createNode, insertNode, removeNode } = await import("../src/lib/document");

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

/** A service whose every load and save waits until the test answers it. */
function service() {
    const loads = calls<{ id: string }, PageDocument>();
    const saves = calls<{ id: string; document: PageDocument; renamed?: { from: string; to: string }[] }, void>();
    const values: KeyedState<Record<string, ValueData>> = {
        read: async () => undefined,
        readAll: async () => ({}),
        follow: () => () => () => {},
    };
    const listeners = new Set<() => void>();
    return {
        loads,
        saves,
        /** another window saved: the editor hears it */
        changed: () => listeners.forEach((listener) => listener()),
        api: {
            loadPage: loads.call,
            savePage: saves.call,
            onChanged: (listener: () => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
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

/** An editor on `s` with page p1 open and loaded, empty. */
async function opened(s: ReturnType<typeof service>, run: (editor: ReturnType<typeof createEditor>) => Promise<void>) {
    await createRoot(async (dispose) => {
        const editor = createEditor(s.api);
        editor.open("p1");
        (await s.loads.next()).resolve(createDocument());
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
            expect(editor.saving()).toBe(true);
            const first = await s.saves.next();
            expect(count(first.input.document)).toBe(1);
            // two more changes while the first is saving: they wait, and the newer carries the older on
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "after", of: a.id }));
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "after", of: a.id }));
            expect(count(editor.document())).toBe(3);
            expect(s.saves.made).toHaveLength(1);
            first.resolve();
            const second = await s.saves.next();
            expect(count(second.input.document)).toBe(3);
            second.resolve();
            await until(() => !editor.saving());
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
            await until(() => !editor.saving());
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
            expect(second.input.renamed).toEqual([{ from: "Count", to: "Total" }]);
            second.resolve();
            await until(() => !editor.saving());
            expect(errors()).toEqual([]);
        });
    });

    it("calls off a rename whose save failed with nothing after it, so a later rename sends only its own", async () => {
        const s = service();
        setErrors([]);
        await opened(s, async (editor) => {
            editor.apply((doc) => ({ ...doc, values: [{ name: "Count", type: "number" }] }));
            (await s.saves.next()).resolve();
            await until(() => !editor.saving());
            editor.renameValue("Count", "Total");
            (await s.saves.next()).reject(new Error("disk full"));
            await until(() => errors().length > 0);
            expect(editor.document()?.values).toEqual([{ name: "Count", type: "number" }]);
            // renamed again: Sum gets what Count held, with no Count→Total before it to empty Count
            editor.renameValue("Count", "Sum");
            const again = await s.saves.next();
            expect(again.input.renamed).toEqual([{ from: "Count", to: "Sum" }]);
            again.resolve();
            await until(() => !editor.saving());
            // deleted, and a new value made under the name the failed rename gave: nothing moves into it
            editor.apply((doc) => ({ ...doc, values: [{ name: "Total", type: "number" }] }));
            const replaced = await s.saves.next();
            expect(replaced.input.renamed).toBeUndefined();
            replaced.resolve();
            await until(() => !editor.saving());
        });
    });

    it("calls off a failed rename as its save fails, before the page goes back", async () => {
        const s = service();
        setErrors([]);
        await opened(s, async (editor) => {
            editor.apply((doc) => ({ ...doc, values: [{ name: "a", type: "number" }] }));
            (await s.saves.next()).resolve();
            await until(() => !editor.saving());
            editor.renameValue("a", "b");
            (await s.saves.next()).reject(new Error("disk full"));
            // renamed the moment the page is back on what is saved, before the failure is shown
            await until(() => !editor.saving());
            editor.renameValue("a", "z");
            const again = await s.saves.next();
            expect(again.input.renamed).toEqual([{ from: "a", to: "z" }]);
            again.resolve();
            await until(() => errors().length > 0 && !editor.saving());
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
            expect(swap.input.renamed).toEqual([{ from: "a", to: "tmp" }, { from: "b", to: "a" }, { from: "tmp", to: "b" }]);
            swap.resolve();
            await until(() => !editor.saving());
            expect(s.saves.made).toHaveLength(2);
        });
    });

    it("drops a reload that started before a change, so the change stays and the next one builds on it", async () => {
        const s = service();
        await opened(s, async (editor) => {
            // another window saved: the page is read again
            s.changed();
            const stale = await s.loads.next();
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
            (await s.saves.next()).resolve();
            await until(() => !editor.saving());
            // the read answers late, with the page as it was before the change
            stale.resolve(createDocument());
            await stale.answer;
            await Promise.resolve();
            expect(count(editor.document())).toBe(1);
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "after", of: doc.root.children![0].id }));
            const next = await s.saves.next();
            expect(count(next.input.document)).toBe(2);
            next.resolve();
            await until(() => !editor.saving());
        });
    });

    it("reads a page switched back to after its waiting save, so the next change keeps it", async () => {
        const s = service();
        // what the service holds: a load reads what is there when it arrives, and answers once the test lets it; a save keeps its page once answered
        const held = new Map([["p1", createDocument()], ["p2", createDocument()]]);
        const api = {
            ...s.api,
            loadPage: ({ id }: { id: string }) => {
                const doc = held.get(id)!;
                return s.loads.call({ id }).then(() => doc);
            },
            savePage: async (input: { id: string; document: PageDocument }) => {
                await s.saves.call(input);
                held.set(input.id, input.document);
            },
        };
        await createRoot(async (dispose) => {
            const editor = createEditor(api);
            const answer = async () => (await s.loads.next()).resolve(createDocument());
            editor.open("p1");
            await answer();
            await until(() => editor.document() !== undefined);
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "inside", of: doc.root.id }));
            expect(editor.unsaved()).toBe(true);
            const first = await s.saves.next();
            editor.open("p2");
            await answer();
            await until(() => editor.page() === "p2" && editor.document()?.root.id === held.get("p2")!.root.id);
            // back before the first save landed: its read waits for it
            editor.open("p1");
            expect(s.loads.made).toHaveLength(2);
            expect(editor.document()).toBeUndefined();
            first.resolve();
            await answer();
            await until(() => count(editor.document()) === 1);
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "after", of: doc.root.children![0].id }));
            (await s.saves.next()).resolve();
            await until(() => !editor.unsaved());
            expect(count(held.get("p1"))).toBe(2);
            dispose();
        });
    });

    it("shows a preview without saving it, until it is applied or dropped", async () => {
        const s = service();
        await opened(s, async (editor) => {
            const owner = {};
            const restyle = (accent: "green" | "pink") => (doc: PageDocument) => ({ ...doc, style: { ...doc.style, accent } });
            editor.preview(owner, restyle("green"));
            expect(editor.document()?.style.accent).toBe("green");
            expect(editor.unsaved()).toBe(false);
            // someone else's drop leaves it
            editor.discard({});
            expect(editor.document()?.style.accent).toBe("green");
            editor.discard(owner);
            expect(editor.document()?.style.accent).toBe("blue");
            editor.preview(owner, restyle("green"));
            editor.apply(restyle("pink"));
            expect(editor.document()?.style.accent).toBe("pink");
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
            editor.preview({}, (doc) => ({ ...doc, style: { ...doc.style, accent: "green" } }));
            expect(editor.document()?.root.children).toHaveLength(1);
            save.reject(new Error("disk full"));
            await until(() => !editor.unsaved());
            // the page is back on what is saved: no card, and no preview drawn over it
            expect(editor.document()?.root.children).toHaveLength(0);
            expect(editor.document()?.style.accent).toBe("blue");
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

    it("drops a load answered after another page was opened", async () => {
        const s = service();
        await createRoot(async (dispose) => {
            const editor = createEditor(s.api);
            editor.open("p1");
            const late = await s.loads.next();
            editor.open("p2");
            const second = createDocument();
            (await s.loads.next()).resolve(second);
            await until(() => editor.document() !== undefined);
            late.resolve(createDocument());
            // the store heard the late answer before this await returns: it asked first
            await late.answer;
            expect(editor.page()).toBe("p2");
            expect(editor.document()?.root.id).toBe(second.root.id);
            dispose();
        });
    });
});
