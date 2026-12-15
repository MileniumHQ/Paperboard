// The editor store's saves: a change shows at once, saves run in the order
// they were made, a failed save puts the last saved document back and says
// so, and a late load of a page switched away from is dropped.
import { describe, expect, it, mock } from "bun:test";
import { createRoot } from "solid-js";
import type { KeyedState } from "@mileniumhq/paperapi";
import * as latest from "../../../packages/paperui/src/utils/latest";
import * as keepUnchanged from "../../../packages/paperui/src/utils/keepUnchanged";
import * as savedValue from "../../../packages/paperui/src/utils/savedValue";
import type { PageDocument, ValueData } from "../src/lib/contract";

// PaperUI's real save, read and state helpers; only its toast is caught here
const errors: string[] = [];
mock.module("@mileniumhq/paperui", () => ({
    ...latest,
    ...keepUnchanged,
    ...savedValue,
    showError: (title: string) => {
        errors.push(title);
        return "";
    },
}));
const { createEditor } = await import("../src/editor/store");
const { createDocument, createNode, insertNode, removeNode } = await import("../src/lib/document");

/** A promise settled from outside, for a service call held open. */
function held<T>() {
    let resolve!: (value: T) => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A service whose every load and save waits until the test settles it. */
function service() {
    const loads: { id: string; answer: ReturnType<typeof held<PageDocument>> }[] = [];
    const saves: { id: string; document: PageDocument; answer: ReturnType<typeof held<void>> }[] = [];
    const values: KeyedState<Record<string, ValueData>> = {
        read: async () => undefined,
        readAll: async () => ({}),
        follow: () => () => () => {},
    };
    return {
        loads,
        saves,
        api: {
            loadPage: ({ id }: { id: string }) => {
                const answer = held<PageDocument>();
                loads.push({ id, answer });
                return answer.promise;
            },
            savePage: ({ id, document }: { id: string; document: PageDocument }) => {
                const answer = held<void>();
                saves.push({ id, document, answer });
                return answer.promise;
            },
            onChanged: () => () => {},
            values,
        },
    };
}

const texts = (doc: PageDocument | undefined) => doc?.root.children?.length;

describe("the editor", () => {
    it("shows a change at once and saves in order, skipping a change a newer one carries on", async () => {
        const s = service();
        await createRoot(async (dispose) => {
            const editor = createEditor(s.api);
            editor.open("p1");
            await flush();
            s.loads[0].answer.resolve(createDocument());
            await flush();
            const root = editor.document()!.root.id;
            const a = createNode("text");
            editor.apply((doc) => insertNode(doc, a, { kind: "inside", of: root }));
            expect(texts(editor.document())).toBe(1);
            expect(editor.saving()).toBe(true);
            await flush();
            // the first save is out; the next two changes wait behind it, and the newer carries the older on
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "after", of: a.id }));
            editor.apply((doc) => insertNode(doc, createNode("text"), { kind: "after", of: a.id }));
            expect(texts(editor.document())).toBe(3);
            await flush();
            expect(s.saves.map((save) => texts(save.document))).toEqual([1]);
            s.saves[0].answer.resolve();
            await flush();
            expect(s.saves.map((save) => texts(save.document))).toEqual([1, 3]);
            s.saves[1].answer.resolve();
            await flush();
            expect(editor.saving()).toBe(false);
            expect(texts(editor.document())).toBe(3);
            dispose();
        });
    });

    it("puts the last saved document back when a save fails, and says so", async () => {
        const s = service();
        errors.length = 0;
        await createRoot(async (dispose) => {
            const editor = createEditor(s.api);
            editor.open("p1");
            await flush();
            s.loads[0].answer.resolve(createDocument());
            await flush();
            const a = createNode("text");
            editor.apply((doc) => insertNode(doc, a, { kind: "inside", of: doc.root.id }));
            await flush();
            s.saves[0].answer.resolve();
            await flush();
            editor.select(a.id);
            editor.apply((doc) => removeNode(doc, a.id));
            expect(texts(editor.document())).toBe(0);
            expect(editor.selected()).toBeUndefined();
            await flush();
            s.saves[1].answer.reject(new Error("disk full"));
            await flush();
            expect(texts(editor.document())).toBe(1);
            expect(errors).toHaveLength(1);
            dispose();
        });
    });

    it("drops a load answered after another page was opened", async () => {
        const s = service();
        await createRoot(async (dispose) => {
            const editor = createEditor(s.api);
            editor.open("p1");
            await flush();
            editor.open("p2");
            await flush();
            const second = createDocument();
            s.loads[1].answer.resolve(second);
            await flush();
            s.loads[0].answer.resolve(createDocument());
            await flush();
            expect(editor.page()).toBe("p2");
            expect(editor.document()?.root.id).toBe(second.root.id);
            dispose();
        });
    });
});
