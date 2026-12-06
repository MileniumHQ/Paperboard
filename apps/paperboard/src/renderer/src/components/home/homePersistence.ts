import { type Accessor, batch, createSignal, onCleanup } from "solid-js";
import { config, errorMessage, HOME_LAYOUTS, homeApi, type HomeLayoutName } from "@mileniumhq/paperapi";
import { sameData } from "@mileniumhq/paperui";
import { logToMain, type ComputerInfo } from "../../lib/shell";
import {
    OLD_HOME_LAYOUT_IDS,
    parseHomeLayout,
    parsePhoneLayout,
    renamedComputers,
    serializeHomeLayout,
    THIS_COMPUTER,
    type HomeItem,
} from "../../lib/homeLayout";

const SAVE_DEBOUNCE_MS = 250;

export type HomeLoadState = "loading" | "ready" | { error: string };

export interface HomePersistence {
    /** what Home shows */
    items: Accessor<HomeItem[]>;
    loadState: Accessor<HomeLoadState>;
    /** why the last save failed, until a save goes through */
    saveError: Accessor<string | null>;
    /**
     * A Home never arranged: "default", this computer at a glance, or on a
     * phone the window's layout when that was arranged. The caller lays it
     * out for the room it has with show(); null once it is arranged.
     */
    unarranged: Accessor<HomeItem[] | "default" | null>;
    /** shows a layout that is not saved until it is changed */
    show(items: HomeItem[]): void;
    /** shows `next` and saves it, a moment later, after the changes that follow it */
    commit(next: HomeItem[]): void;
    load(): Promise<void>;
    /** reads Home again, as it stands, when what names the computers changed */
    refresh(): void;
    /** saves again what failed to save */
    retrySave(): void;
    /** replaces a layout that can't be read with an empty one: only when the person asks */
    startOver(): Promise<void>;
}

const parse = (layout: HomeLayoutName, raw: unknown) => (layout === "phone" ? parsePhoneLayout(raw) : parseHomeLayout(raw));

// Home is the same on every paired computer: its window and phone layouts
// are on the list they all hold (homeApi), and a change made on one shows on
// the others as they hear of it. That list names each computer by the id they
// all know it by, which the shell calls "local" on the computer it runs on.
//
// An unreadable layout is shown as an error and never saved over by
// accident: nothing is saved until it is read, and only Start over replaces
// it. Saves are debounced and run one at a time, in order; whatever is still
// unsaved when Home goes is saved then. A change heard while one made here
// is unsaved waits for that save, which is the newest.
export function createHomePersistence(phone: Accessor<boolean>, computers: Accessor<readonly Pick<ComputerInfo, "id" | "sharedId" | "isLocal">[]>): HomePersistence {
    const layout = (): HomeLayoutName => (phone() ? "phone" : "window");
    const [items, setItems] = createSignal<HomeItem[]>([]);
    const [loadState, setLoadState] = createSignal<HomeLoadState>("loading");
    const [saveError, setSaveError] = createSignal<string | null>(null);
    const [unarranged, setUnarranged] = createSignal<HomeItem[] | "default" | null>(null);
    // the id every computer knows this one by, as its daemon says, until the shell's list does
    let self: string | null = null;
    const sharedIdOf = (computer: Pick<ComputerInfo, "sharedId" | "isLocal">) => computer.sharedId ?? (computer.isLocal ? self : null) ?? undefined;
    // a computer the shell doesn't know by a shared id (paired one way) keeps the id it has
    const toShared = (list: HomeItem[]) =>
        renamedComputers(list, (id) => {
            const computer = computers().find((c) => c.id === id);
            return (computer && sharedIdOf(computer)) ?? id;
        });
    const fromShared = (list: HomeItem[]) => renamedComputers(list, (id) => computers().find((c) => sharedIdOf(c) === id)?.id ?? id);

    // a layout that says the same keeps its tiles
    const keep = <T,>(set: (next: T) => void, before: T, next: T) => {
        if (!sameData(before, next)) set(next);
    };
    // TODO(remove after v0.6): Home as v0.4 kept it, in this computer's own
    // settings, becomes every computer's when they have none yet. Looked for
    // once, on the first read that answers.
    let lookedForOld = false;
    const bringOldHome = async (layouts: Record<HomeLayoutName, unknown>) => {
        if (lookedForOld) return;
        if (layouts.window === null && layouts.phone === null) {
            for (const name of HOME_LAYOUTS) {
                const old = await config.get(OLD_HOME_LAYOUT_IDS[name], undefined, THIS_COMPUTER);
                if (old === null || old === undefined) continue;
                const shared = serializeHomeLayout(toShared(parse(name, old)));
                await homeApi.set(name, shared);
                layouts[name] = shared;
            }
        }
        lookedForOld = true;
    };

    const show = (layouts: Record<HomeLayoutName, unknown>) => {
        const raw = layouts[layout()];
        const window = layouts.window;
        // parsed before anything changes: a layout that can't be read changes nothing
        const next = raw !== null ? fromShared(parse(layout(), raw)) : null;
        // a phone never arranged shows the window's Home, laid out on pages
        // as tall as the screen, until it is changed; nothing is saved until then
        const follows = raw !== null ? null : phone() && window !== null ? fromShared(parseHomeLayout(window)) : "default";
        batch(() => {
            keep(setUnarranged, unarranged(), follows);
            if (next) keep(setItems, items(), next);
            setLoadState("ready");
        });
    };

    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let saving = false;
    let dirty = false;
    // each change made here; a read that began before one doesn't undo it
    let edits = 0;
    let reads = 0;
    const read = async (first: boolean) => {
        const mine = ++reads;
        const editsBefore = edits;
        if (first) setLoadState("loading");
        let layouts: Record<HomeLayoutName, unknown>;
        try {
            const answer = await homeApi.get();
            self = answer.computerId;
            layouts = answer.layouts;
            await bringOldHome(layouts);
        } catch (err) {
            if (mine !== reads) return;
            logToMain("error", "Failed to load the Home layout:", err);
            // Home as it stands stays: the next change, or the connection coming back, reads it again
            if (!first && loadState() === "ready") return;
            setLoadState({ error: errorMessage(err) });
            return;
        }
        // a newer read, or a change here, has what this one would
        if (mine !== reads || edits !== editsBefore || dirty || saving) return;
        try {
            show(layouts);
        } catch (err) {
            // never shown over, or saved over: Home says it can't read it
            logToMain("error", "Failed to read the Home layout:", err);
            setLoadState({ error: errorMessage(err) });
        }
    };

    const flush = async () => {
        clearTimeout(saveTimer);
        if (saving || !dirty || loadState() !== "ready") return;
        saving = true;
        dirty = false;
        try {
            await homeApi.set(layout(), serializeHomeLayout(toShared(items())));
            setSaveError(null);
        } catch (err) {
            logToMain("error", "Failed to save the Home layout:", err);
            dirty = true;
            setSaveError(errorMessage(err));
        } finally {
            saving = false;
        }
        // a change made while the save was in flight gets its own save
        if (dirty && !saveError()) saveTimer = setTimeout(() => void flush(), SAVE_DEBOUNCE_MS);
    };

    const commit = (next: HomeItem[]) => {
        edits++;
        batch(() => {
            setUnarranged(null);
            setItems(next);
        });
        dirty = true;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => void flush(), SAVE_DEBOUNCE_MS);
    };

    const startOver = async () => {
        try {
            await homeApi.set(layout(), serializeHomeLayout([]));
            edits++;
            batch(() => {
                setUnarranged(null);
                setItems([]);
                setLoadState("ready");
            });
        } catch (err) {
            logToMain("error", "Failed to reset the Home layout:", err);
            setLoadState({ error: errorMessage(err) });
        }
    };

    // another computer arranged Home, or this one's connection came back
    const offChanged = homeApi.onChanged(() => {
        if (loadState() !== "loading") void read(false);
    });

    onCleanup(() => {
        offChanged();
        clearTimeout(saveTimer);
        void flush();
    });

    return {
        items,
        loadState,
        saveError,
        unarranged,
        show: setItems,
        commit,
        load: () => read(true),
        refresh: () => {
            if (loadState() !== "loading") void read(false);
        },
        retrySave: () => {
            setSaveError(null);
            void flush();
        },
        startOver,
    };
}
