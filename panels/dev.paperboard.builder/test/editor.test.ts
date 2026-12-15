// The editor store's saves: a change shows at once, saves run in the order
// they were made, a failed save puts the last saved document back and says
// so, and a late load of a page switched away from is dropped.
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
    const saves = calls<{ id: string; document: PageDocument }, void>();
    const values: KeyedState<Record<string, ValueData>> = {
        read: async () => undefined,
        readAll: async () => ({}),
        follow: () => () => () => {},
    };
    return {
        loads,
        saves,
        api: { loadPage: loads.call, savePage: saves.call, onChanged: () => () => {}, values },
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
