// The UI's one line to the service: the panel's contract client, its
// mirrored state, and the conversation's entries. Nothing here decides
// anything; the service owns the agent, its computer and the conversation,
// so every open window agrees.

import { errorMessage, onComputer } from "@mileniumhq/paperapi";
import { createLatest, showError } from "@mileniumhq/paperui";
import { createEffect, createMemo, createSignal, on } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { createFiles } from "./files";
import { createSettingsQueue } from "./settingsQueue";
import type { Agents } from "./agents";
import { DEFAULT_STATE, LIMITS, agentsContract, type AiState, type ChatEntry } from "../contract";

type Hydration = "loading" | "ready" | "failed";

/** The agent on one computer, or the place for one. */
export function createAgent(computer: string, agents: Agents) {
    const client = onComputer(computer).service(agentsContract);
    const { calls, events } = client;
    const mirror = client.state;
    const [state, setState] = createStore<AiState>(structuredClone(DEFAULT_STATE));
    const [entries, setEntries] = createStore<ChatEntry[]>([]);
    const [hydration, setHydration] = createSignal<Hydration>("loading");
    const [error, setError] = createSignal<string | null>(null);

    const offState = mirror.subscribe((full) => setState(reconcile(full)));
    // an entry is whole every time: add it, or replace the copy we have
    const offEntry = events.entry((entry) => {
        const i = entries.findIndex((e) => e.id === entry.id);
        if (i >= 0) setEntries(i, reconcile(entry));
        else setEntries(entries.length, entry);
    });

    // someone started over (here or in another window)
    const offCleared = events.cleared(() => {
        setEntries([]);
        files.clear();
        // a read on its way still has what was cleared
        void load(false);
    });
    // another conversation is current now (here or in another window): its history replaces what's shown
    const offSwitched = events.switched(() => {
        setEntries([]);
        files.clear();
        void load(false);
    });

    const files = createFiles(calls);

    // a switch or a retry starts a newer read: an older one's answer (another conversation's history, maybe) is dropped
    const latest = createLatest();
    /**
     * The state (when asked) and then the current conversation so far; entries that arrived as events
     * while it was on its way are kept. Failure is shown, with a way to retry; a conversation already shown
     * and only read again (`again`) stays.
     */
    const load = async (withState: boolean, again = false) => {
        const current = latest();
        // what is shown as it starts is the history's to say: another conversation may be the current one by now
        const before = new Set(entries.map((e) => e.id));
        try {
            if (withState) {
                const full = await mirror.refresh();
                if (current()) setState(reconcile(full));
            }
            const history = await calls.history({ limit: LIMITS.history });
            if (!current()) return;
            const known = new Set(history.map((e) => e.id));
            setEntries(reconcile([...history, ...entries.filter((e) => !known.has(e.id) && !before.has(e.id))]));
            setHydration("ready");
        } catch (e) {
            if (!current()) return;
            if (again && hydration() === "ready") {
                // a computer that went away again says so itself, and is read when it's back
                if (place()?.status === "connected") showError("Couldn't read the conversation again", e);
                return;
            }
            setError(errorMessage(e));
            setHydration("failed");
        }
    };

    /** Hydrate (again): state, then the conversation so far. */
    const hydrate = () => {
        setHydration("loading");
        setError(null);
        return load(true);
    };
    // read once its computer answers, and again each time it comes back: what happened meanwhile wasn't heard here
    const backs = new Set<() => void>();
    let seen = false;
    const place = createMemo(() => agents.computer(computer));
    createEffect(
        on(
            () => place()?.status === "connected",
            (connected) => {
                if (!connected) return;
                void load(true, true);
                if (seen) for (const back of [...backs]) back();
                seen = true;
            },
        ),
    );

    /** every change to the settings goes through here, one at a time, each built from the settings as they then stand */
    const saveSettings = createSettingsQueue({
        current: () => state.settings,
        write: (settings) => calls.setup({ settings }),
        refresh: async () => setState(reconcile(await mirror.refresh())),
    });

    return {
        /** the id of the computer it runs on */
        computer,
        /** it runs on the computer this page is connected to */
        isThis: () => place()?.isThis ?? false,
        /** where it runs, in a sentence: "this computer", or another's name */
        where: () => (place()?.isThis ? "this computer" : (place()?.name ?? "its computer")),
        /** the same, as the person's: "your computer", or another's name */
        yours: () => (place()?.isThis ? "your computer" : (place()?.name ?? "its computer")),
        /** the name of its computer, where there are several */
        on: () => (agents.several() ? place()?.name : undefined),
        state,
        /** what the person named their agent; every view that shows it waits for the settings, which name it */
        name: () => state.settings?.name ?? "Your agent",
        entries,
        hydration,
        error,
        hydrate,
        /** everything the page asks the service, as the contract says it */
        calls,
        /** what the service tells every open window */
        events,
        /** hears that its computer is back: what it announced meanwhile wasn't heard */
        onBack: (listener: () => void) => {
            backs.add(listener);
            return () => void backs.delete(listener);
        },
        saveSettings,
        files,
        dispose: () => {
            offState();
            offEntry();
            offCleared();
            offSwitched();
            files.clear();
            mirror.dispose();
        },
    };
}

export type Agent = ReturnType<typeof createAgent>;
