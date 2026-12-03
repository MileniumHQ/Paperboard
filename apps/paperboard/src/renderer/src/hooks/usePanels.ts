import { batch, createEffect, createMemo, createSignal, mapArray, on, onCleanup } from "solid-js";
import { createStore, produce, reconcile } from "solid-js/store";
import { panelsApi, type InvalidPanel, type PanelItem, errorMessage } from "@mileniumhq/paperapi";
import { logToMain } from "../lib/shell";
import { unsavedPanels } from "../lib/unsavedPanels";

// every opened key is walked by PanelView's frame bookkeeping and LRU, so
// the list is bounded: past the cap the oldest is dropped, and reopening it
// adds it again. Never dropped: the one just opened, nor one whose page
// holds unsaved work.
const MAX_OPENED_PANELS = 50;

const byName = (panels: PanelItem[]) => [...panels].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

/** The panels of every listed computer, followed as they change, and the ones opened. */
export function usePanels(computerIds: () => readonly string[], computersLoaded: () => boolean) {
    // Reconciled by panel id, like the computers: a refresh lists every
    // panel afresh, and new objects would remount each tile and library card.
    // A panel stays the same object and only what changed notifies.
    const [panelStore, setPanelStore] = createStore<Record<string, PanelItem[]>>({});
    const panelsByComputer = () => panelStore;
    // installed panels whose manifest the computer refuses, with why
    const [invalidStore, setInvalidStore] = createStore<Record<string, InvalidPanel[]>>({});
    // panels Paperboard has that the computer couldn't get, with why
    const [missingStore, setMissingStore] = createStore<Record<string, InvalidPanel[]>>({});
    // `computerId::panelId` of each panel opened
    const [openedPanels, setOpenedPanels] = createSignal<string[]>([]);
    const [reloadTokens, setReloadTokens] = createSignal<
        Record<string, number>
    >({});
    // a failed refresh keeps the prior list and holds why it failed, for a retry
    const [panelsLoadError, setPanelsLoadError] = createSignal<
        Record<string, string>
    >({});
    // a removed panel is still called by its name
    const names = new Map<string, string>();
    const panelName = (compId: string, panelId: string) =>
        panelStore[compId]?.find((p) => p.id === panelId)?.name ?? names.get(panelId) ?? panelId;

    // a removed computer's panels are gone with it: their lists and frames
    const forgetPanels = (compId: string) =>
        batch(() => {
            setPanelStore(produce((panels) => {
                delete panels[compId];
            }));
            setInvalidStore(produce((invalid) => {
                delete invalid[compId];
            }));
            setMissingStore(produce((missing) => {
                delete missing[compId];
            }));
            setPanelsLoadError(({ [compId]: _, ...others }) => others);
            setOpenedPanels((prev) => prev.filter((k) => !k.startsWith(`${compId}::`)));
        });

    const openPanel = (key: string) =>
        setOpenedPanels((prev) => {
            // Opening an already-open panel must NOT rebuild the list:
            // a new array reorders the keys, which makes PanelView's
            // <For> move live iframes in the DOM, and detaching/reinserting
            // an iframe flickers its contents. Membership only.
            if (prev.includes(key)) return prev;
            const next = [...prev, key];
            if (next.length <= MAX_OPENED_PANELS) return next;
            const drop = next.findIndex((k) => k !== key && !unsavedPanels().has(k));
            if (drop !== -1) next.splice(drop, 1);
            return next;
        });
    const closePanel = (key: string) => setOpenedPanels((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : prev));

    // Fetches name their computer explicitly. Many things refresh a
    // computer's list at once (a removal, an update, a reconnect): only the
    // newest request's answer lands, so an older list answering last can't
    // bring back a panel that is gone. An older request ends with the newest:
    // whoever waited for it goes on with the list as it is now.
    const latestRequest = new Map<string, Promise<void>>();
    const refreshPanelsForComputer = (compId: string): Promise<void> => {
        const request: Promise<void> = Promise.resolve().then(() => readPanels(compId, () => latestRequest.get(compId) === request)).then(() => {
            const newest = latestRequest.get(compId);
            return newest === request ? undefined : newest;
        });
        latestRequest.set(compId, request);
        return request;
    };
    const readPanels = async (compId: string, current: () => boolean) => {
        try {
            const { panels, invalid, missing } = await panelsApi.listInstalled(compId);
            if (!current()) return;
            for (const panel of panels) names.set(panel.id, panel.name);
            batch(() => {
                // by name, the same on every computer: a computer lists its panels in whatever order its disk keeps them
                setPanelStore(compId, reconcile(byName(panels), { key: "id" }));
                setInvalidStore(compId, reconcile(invalid, { key: "id" }));
                setMissingStore(compId, reconcile(missing, { key: "id" }));
                setPanelsLoadError((prev) => (prev[compId] === "" ? prev : { ...prev, [compId]: "" }));
            });
        } catch (err) {
            logToMain("error", "Failed to load installed panels for", compId, err);
            if (!current()) return;
            setPanelsLoadError((prev) => ({ ...prev, [compId]: errorMessage(err) }));
        }
    };

    // each computer's list, read once it is known and again whenever it may
    // have changed: here, in another window, or on another computer
    const ids = createMemo<readonly string[]>(() => (computersLoaded() ? computerIds() : []), [], {
        equals: (before, after) => before.join("\u0000") === after.join("\u0000"),
    });
    const follow = mapArray(ids, (id) => {
        void refreshPanelsForComputer(id);
        onCleanup(panelsApi.onChanged(() => void refreshPanelsForComputer(id), id));
        // gone from the list, here or on another computer: an answer still out isn't its
        onCleanup(() => {
            latestRequest.delete(id);
            forgetPanels(id);
        });
    });
    createEffect(on(follow, () => undefined));

    return {
        panelsByComputer,
        invalidPanelsByComputer: () => invalidStore,
        missingPanelsByComputer: () => missingStore,
        panelName,
        openedPanels,
        openPanel,
        closePanel,
        reloadTokens,
        setReloadTokens,
        panelsLoadError,
        refreshPanelsForComputer,
    };
}

export type { PanelItem };
