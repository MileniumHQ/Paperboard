import { expect, mock, test } from "bun:test";
import type { PanelItem } from "@mileniumhq/paperapi";

// Bun resolves solid-js to its server build, where nothing is reactive.
const solid: typeof import("solid-js") = await import(Bun.resolveSync("solid-js/dist/solid.js", import.meta.dir));
mock.module("solid-js", () => solid);
const store: typeof import("solid-js/store") = await import(Bun.resolveSync("solid-js/store/dist/store.js", import.meta.dir));
mock.module("solid-js/store", () => store);
const { createLauncherRows } = await import("../../src/renderer/src/components/launcher/launcherPanels");

const panel = (disabled?: boolean) => ({ id: "p", name: "P", ...(disabled ? { disabled } : {}) }) as PanelItem;
const computer = (id: string, isLocal = false) => ({ id, isLocal, status: { connected: true } });

test("a tile that moves to another computer's copy keeps its row and leaves both lists as they were", () => {
    solid.createRoot((dispose) => {
        const [lists, setLists] = store.createStore<Record<string, PanelItem[]>>({ a: [panel()], b: [panel()] });
        const rows = createLauncherRows(() => [computer("a"), computer("b")], () => lists);
        const row = rows[0];
        expect(row).toMatchObject({ computerId: "a", state: "ready" });
        setLists("a", store.reconcile([panel(true)], { key: "id" }));
        expect(rows[0]).toBe(row!);
        expect(row).toMatchObject({ computerId: "b", state: "ready" });
        expect(lists.a![0]!.disabled).toBe(true);
        expect(lists.b![0]!.disabled).toBeUndefined();
        dispose();
    });
});

test("this computer's copy stands for a panel even where it's disabled", () => {
    solid.createRoot((dispose) => {
        const rows = createLauncherRows(() => [computer("a"), computer("here", true)], () => ({ a: [panel()], here: [panel(true)] }));
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ computerId: "here", state: "disabled" });
        dispose();
    });
});
