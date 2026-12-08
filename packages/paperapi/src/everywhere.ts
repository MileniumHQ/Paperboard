// A panel's service as every paired computer runs it: one mirror of its
// state per computer, with how that computer is. Nothing is copied between
// them; each service alone changes its own. A computer loads, fails and
// comes back by itself, and the page never waits for another's.
import { computersApi, onComputer, type Computer, type ComputerApis } from "./computers";
import { PANELS_EVENT } from "./channels";
import { clientOn, type PanelContract, type StateOf } from "./contract";
import { debugErr } from "./debug";
import { errorCode, errorMessage } from "./errors";
import { thisComputerId } from "./identity";
import { getTransport } from "./ipc";
import { announcePage } from "./pages";

/**
 * How a computer's service stands: "off" can't be reached, "outdated" says
 * something this version of the panel can't read, "missing" doesn't have
 * the panel (yet), and "disabled" has it and doesn't run it.
 */
export type ComputerStatus = "connecting" | "connected" | "off" | "outdated" | "missing" | "disabled";

export interface PanelComputer<T> extends Computer {
    status: ComputerStatus;
    /** why it isn't connected */
    error?: string;
    /** its service's state; undefined while nothing is known of it */
    state?: T;
    /** the state is what was last seen here, not what is now */
    stale: boolean;
}

export interface Everywhere<C extends PanelContract<any>> {
    /** every computer, this one first */
    computers(): readonly PanelComputer<StateOf<C>>[];
    /** hears them after each change */
    subscribe(listener: (computers: readonly PanelComputer<StateOf<C>>[]) => void): () => void;
    /** this computer's service's state, once it is read; rejects with why it can't be */
    ready(): Promise<void>;
    /** the panel's APIs on one of them */
    on(id: string): ComputerApis;
    dispose(): void;
}

const RETRY_MS = 5_000;
const SAVE_AFTER_MS = 1_000;
// what is kept of a computer that's off: a list, never a whole panel's data
const KEPT_MAX = 256 * 1024;

const keptAt = (panelId: string, id: string) => `paperboard:last-seen:${panelId}:${id}`;

function readKept(panelId: string, id: string): unknown {
    try {
        const kept = localStorage.getItem(keptAt(panelId, id));
        return kept === null ? undefined : JSON.parse(kept);
    } catch (err) {
        debugErr("what was last seen of a computer", err); // quiet: nothing is shown of a computer that's off, and the page works without
        return undefined;
    }
}

function keep(panelId: string, id: string, state: unknown): void {
    try {
        const text = state === undefined ? "" : JSON.stringify(state);
        if (text && text.length <= KEPT_MAX) localStorage.setItem(keptAt(panelId, id), text);
        else localStorage.removeItem(keptAt(panelId, id));
    } catch (err) {
        debugErr("keeping what was last seen of a computer", err); // quiet: nothing is shown of it while it's off, and the page works without
    }
}

/** The panel's service on every paired computer. The contract declares the state that is mirrored. */
export function everywhere<C extends PanelContract<any>>(contract: C): Everywhere<C> {
    type T = StateOf<C>;
    const shape = (contract.state as { shape: { check(value: unknown, at: string, strict: boolean): string | null } } | undefined)?.shape;
    if (!shape) throw new Error(`${contract.panelId}'s contract declares no state to follow on every computer`);

    interface Watched {
        entry: PanelComputer<T>;
        load(): Promise<void>;
        /** keeps what was last seen now, when it waits to be kept */
        flush(): void;
        stop(): void;
    }
    const watched = new Map<string, Watched>();
    const listeners = new Set<(computers: readonly PanelComputer<T>[]) => void>();
    let order: string[] = [];
    let shown: readonly PanelComputer<T>[] = [];
    let disposed = false;

    const tell = () => {
        if (disposed) return;
        shown = order.map((id) => watched.get(id)!.entry);
        for (const listener of [...listeners]) listener(shown);
    };

    const watch = (computer: Computer): Watched => {
        const { id, isThis } = computer;
        const last = isThis ? undefined : readKept(contract.panelId, id);
        const usable = last !== undefined && shape.check(last, "", false) === null;
        // one hold on the computer's mirror for as long as it is watched, let go in stop():
        // every client asked for its state holds the mirror again, and keeps it until disposed
        const mirror = clientOn(contract, undefined, id).state!;
        const transport = getTransport(id);
        let retry: ReturnType<typeof setTimeout> | undefined;
        let saving: ReturnType<typeof setTimeout> | undefined;
        let stopped = false;
        // whether the whole state was read once: until then a push is only its own part, over the contract's initial state
        let seen = false;
        const self: Watched = {
            entry: { ...computer, status: "connecting", stale: usable, ...(usable ? { state: last as unknown as T } : {}) },
            load: async () => {},
            flush: () => {},
            stop: () => {},
        };
        const change = (next: Partial<PanelComputer<T>>) => {
            if (stopped) return;
            self.entry = { ...self.entry, ...next };
            tell();
        };
        const got = (state: T) => {
            if (stopped) return;
            const problem = shape.check(state, "", false);
            if (problem) {
                change({ status: "outdated", error: problem, stale: self.entry.state !== undefined });
                return;
            }
            change({ status: "connected", error: undefined, state, stale: false });
            if (isThis || saving) return;
            saving = setTimeout(() => {
                saving = undefined;
                keep(contract.panelId, id, self.entry.state);
            }, SAVE_AFTER_MS);
        };
        const lost = (error: string | undefined) => change({ status: "off", error: error ?? self.entry.error, stale: self.entry.state !== undefined });
        let reading = 0;
        let failed = 0;
        // the newest answer said why it can't be asked: nothing older, nor a push over it, says otherwise
        let failing = false;
        self.load = async () => {
            const read = ++reading;
            clearTimeout(retry);
            retry = undefined;
            try {
                const state = await mirror.refresh();
                // a later read already said why it can't be asked
                if (read < failed) return;
                seen = true;
                failing = false;
                got(state as unknown as T);
            } catch (err) {
                if (stopped || read !== reading) throw err;
                failed = read;
                failing = true;
                if (!transport.isConnected()) lost(errorMessage(err));
                else {
                    // it's there, and its service isn't (yet)
                    const code = errorCode(err);
                    change({ status: code === "NOT_FOUND" ? "missing" : code === "DISABLED" ? "disabled" : "connecting", error: errorMessage(err), stale: self.entry.state !== undefined });
                    retry = setTimeout(() => void self.load().catch(() => undefined), RETRY_MS); // quiet: the entry says why
                }
                throw err;
            }
        };
        let pageTold = false;
        const onStatus = ({ connected, error }: { connected: boolean; error?: string }) => {
            if (!connected) return lost(error);
            if (!isThis && !pageTold) {
                pageTold = true;
                announcePage(contract.panelId, id);
            }
            void self.load().catch(() => undefined); // quiet: the entry says why
        };
        transport.onStatus(onStatus);
        const off = mirror.subscribe((state) => {
            if (seen && !failing) got(state as unknown as T);
            // its service may be there after all
            else if (retry !== undefined) void self.load().catch(() => undefined); // quiet: the entry says why
        });
        // it may be disabled or removed there, which its service can't say
        const offPanels = transport.subscribeEvent(PANELS_EVENT, () => void self.load().catch(() => undefined)); // quiet: the entry says why
        self.flush = () => {
            if (!saving) return;
            clearTimeout(saving);
            saving = undefined;
            keep(contract.panelId, id, self.entry.state);
        };
        self.stop = () => {
            stopped = true;
            clearTimeout(retry);
            self.flush();
            off();
            offPanels();
            transport.offStatus(onStatus);
            mirror.dispose();
        };
        if (transport.isConnected()) onStatus({ connected: true });
        else transport.keepConnected();
        return self;
    };

    const own = (): Computer => ({ id: thisComputerId() ?? "local", name: "", icon: "indeterminate_question_box", isThis: true });
    // computers that left while no page was open
    const forget = (computers: Computer[]) => {
        const prefix = keptAt(contract.panelId, "");
        try {
            for (const key of Object.keys(localStorage)) {
                if (key.startsWith(prefix) && !computers.some(({ id }) => key === prefix + id)) localStorage.removeItem(key);
            }
        } catch (err) {
            debugErr("forgetting the computers that left", err); // quiet: what is kept of them is shown nowhere
        }
    };
    const follow = (computers: Computer[]) => {
        // this computer's id wasn't known yet
        const self = computers.find((computer) => computer.isThis);
        const before = [...watched.values()].find((w) => w.entry.isThis);
        if (self && before && before.entry.id !== self.id) {
            watched.delete(before.entry.id);
            before.entry = { ...before.entry, id: self.id };
            watched.set(self.id, before);
        }
        const ids = new Set(computers.map((computer) => computer.id));
        for (const [id, old] of watched) {
            if (ids.has(id)) continue;
            watched.delete(id);
            old.stop();
            if (old.entry.isThis) continue;
            keep(contract.panelId, id, undefined);
            // stop dialing it; what else listens there hears it again once it is paired again
            getTransport(id).suspend();
        }
        for (const computer of computers) {
            const known = watched.get(computer.id);
            if (known) known.entry = { ...known.entry, name: computer.name, icon: computer.icon };
            else watched.set(computer.id, watch(computer));
        }
        order = computers.map((computer) => computer.id);
        tell();
    };
    follow([own()]);

    let asked = 0;
    let again: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
        const mine = ++asked;
        clearTimeout(again);
        try {
            const computers = await computersApi.list();
            if (disposed || mine !== asked) return;
            forget(computers);
            follow(computers);
        } catch (err) {
            debugErr("the paired computers", err); // quiet: this computer's own state says when it isn't connected, and the list is read again
            // the connection coming back reads again by itself
            if (!disposed && mine === asked && getTransport("local").isConnected()) again = setTimeout(() => void refresh(), RETRY_MS);
        }
    };
    const offChanged = computersApi.onChanged(() => void refresh());
    const first = refresh();
    // a page closed or reloaded runs no cleanup: what changed in its last second is kept as it goes,
    // or the next page shows the list from before (a server removed, back as it was)
    const flushAll = () => {
        for (const w of watched.values()) w.flush();
    };
    globalThis.addEventListener?.("pagehide", flushAll);

    return {
        computers: () => shown,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        ready: async () => {
            await first;
            const own = [...watched.values()].find((w) => w.entry.isThis);
            if (!own) throw new Error(`${contract.panelId} is no longer followed on every computer`);
            await own.load();
        },
        on: onComputer,
        dispose: () => {
            disposed = true;
            globalThis.removeEventListener?.("pagehide", flushAll);
            clearTimeout(again);
            listeners.clear();
            offChanged();
            for (const w of watched.values()) w.stop();
            watched.clear();
        },
    };
}
