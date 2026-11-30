// The panels of every listed computer (usePanels): a late list never undoes a
// newer one, and a computer that is gone takes its panels and frames with it.
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { panelsApi, type InstalledPanels, type PanelItem } from "@mileniumhq/paperapi";

// Bun resolves solid-js to its server build, where nothing is reactive.
const solid: typeof import("solid-js") = await import(Bun.resolveSync("solid-js/dist/solid.js", import.meta.dir));
mock.module("solid-js", () => solid);
const store: typeof import("solid-js/store") = await import(Bun.resolveSync("solid-js/store/dist/store.js", import.meta.dir));
mock.module("solid-js/store", () => store);
const { usePanels } = await import("../../src/renderer/src/hooks/usePanels");
const { createRoot, createSignal } = solid;

const list = (...ids: string[]): InstalledPanels => ({ panels: ids.map((id) => ({ id, name: id }) as PanelItem), invalid: [], missing: [] });

// each read of a computer's list, answered by the test
let reads: { computer: string; answer: (panels: InstalledPanels) => void }[] = [];
let dispose: (() => void) | undefined;
beforeEach(() => {
    reads = [];
    spyOn(panelsApi, "onChanged").mockImplementation(() => () => undefined);
    spyOn(panelsApi, "listInstalled").mockImplementation((computer) => new Promise((answer) => reads.push({ computer: computer!, answer })));
});
afterEach(() => {
    dispose?.();
    mock.restore();
});

function follow(...computers: string[]) {
    return createRoot((d) => {
        dispose = d;
        const [ids, setIds] = createSignal(computers);
        return { setIds, panels: usePanels(ids, () => true) };
    });
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const ids = (panels: ReturnType<typeof usePanels>, computer: string) => panels.panelsByComputer()[computer]?.map((panel) => panel.id);

test("a refresh a newer one replaced ends with the newer one's list, and its own late answer is dropped", async () => {
    const { panels } = follow("local");
    await settle();
    let ended = false;
    const older = panels.refreshPanelsForComputer("local").then(() => { ended = true; });
    await settle();
    void panels.refreshPanelsForComputer("local");
    await settle();
    reads[1]!.answer(list("old"));
    await settle();
    expect(ended).toBe(false);
    reads[2]!.answer(list("new"));
    await older;
    expect(ids(panels, "local")).toEqual(["new"]);
    reads[0]!.answer(list("oldest"));
    await settle();
    expect(ids(panels, "local")).toEqual(["new"]);
});

test("a computer removed anywhere takes its panels and open frames, and a list still out isn't kept", async () => {
    const { panels, setIds } = follow("local", "studio");
    await settle();
    reads.find((read) => read.computer === "local")!.answer(list("notes"));
    reads.find((read) => read.computer === "studio")!.answer(list("notes"));
    await settle();
    panels.openPanel("local::notes");
    panels.openPanel("studio::notes");
    const out = panels.refreshPanelsForComputer("studio");
    await settle();
    setIds(["local"]);
    expect(ids(panels, "studio")).toBeUndefined();
    expect(panels.openedPanels()).toEqual(["local::notes"]);
    reads.at(-1)!.answer(list("notes"));
    await out;
    expect(ids(panels, "studio")).toBeUndefined();
    expect(ids(panels, "local")).toEqual(["notes"]);
});
