// What a panel shares between the paired computers: small values every one of
// them holds the same copy of, read and changed on the computer this document
// is connected to. The newest change wins, and one made while a computer is
// off reaches it once it's back. It works the same with one computer.
import { SHARED_EVENT } from "./channels";
import type { AnyContract, PanelContract, SharedOf } from "./contract";
import { debugErr } from "./debug";
import { getTransport } from "./ipc";
import type { SharedValues } from "./protocol";

/** One shared field: its values by name. */
export interface SharedField<T> {
    /** what is known now; a value another version of the panel wrote that this one can't read isn't in it */
    all(): Readonly<Record<string, T>>;
    get(name: string): T | undefined;
    /** Changes a value, shown at once. Rejects when it wasn't kept, and shows what stands again. */
    set(name: string, value: T): Promise<void>;
    /** Takes a value out, for every computer. */
    delete(name: string): Promise<void>;
}

export interface Shared<C extends PanelContract<any>> {
    readonly fields: { readonly [F in keyof SharedOf<C>]: SharedField<SharedOf<C>[F]> };
    /** once they are read; rejects with why they can't be */
    ready(): Promise<void>;
    /** hears each change, made here or on another computer */
    subscribe(listener: () => void): () => void;
    dispose(): void;
}

const RETRY_MS = 5_000;
const pendingKey = (field: string, name: string) => `${field}/${name}`;

/** What the panel shares, for a contract that declares it. Each caller holds its own copy, and lets go of it with dispose. */
export function sharedBy<C extends PanelContract<any>>(contract: C): Shared<C> {
    const { panelId, shared: shapes } = contract as unknown as AnyContract;
    const transport = getTransport("local");
    const listeners = new Set<() => void>();
    let read: SharedValues = {};
    let values: SharedValues = {};
    // changes on their way, which a read that left before them doesn't undo
    const pending = new Map<string, { value: unknown }>();
    let disposed = false;

    const show = () => {
        const next: SharedValues = {};
        for (const [field, shape] of Object.entries(shapes)) {
            const now: Record<string, unknown> = { ...read[field] };
            for (const [at, { value }] of pending) {
                const slash = at.indexOf("/");
                if (at.slice(0, slash) !== field) continue;
                if (value === null) delete now[at.slice(slash + 1)];
                else now[at.slice(slash + 1)] = value;
            }
            // a value that says the same stays the same object, and so does a field
            const before = values[field] ?? {};
            for (const [name, value] of Object.entries(now)) {
                if (shape.check(value, "", false) !== null) delete now[name];
                else if (Object.hasOwn(before, name) && JSON.stringify(before[name]) === JSON.stringify(value)) now[name] = before[name];
            }
            const names = Object.keys(now);
            const same = names.length === Object.keys(before).length && names.every((name) => Object.hasOwn(before, name) && before[name] === now[name]);
            next[field] = same && values[field] ? values[field] : now;
        }
        if (Object.entries(next).every(([field, now]) => now === values[field])) return;
        values = next;
        if (!disposed) for (const listener of [...listeners]) listener();
    };

    let asked = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let newest: Promise<void> = Promise.resolve();
    const load = (): Promise<void> => (newest = ask());
    const ask = async (): Promise<void> => {
        const mine = ++asked;
        clearTimeout(retry);
        try {
            // heard from here on, so nothing is missed between this and the next change
            await transport.subscriptionsSettled();
            const answer = await transport.call("shared:list", { panelId });
            if (disposed) return;
            // a newer read has what this one would
            if (mine !== asked) return newest;
            read = answer.values;
            show();
        } catch (err) {
            if (!disposed && mine !== asked) return newest;
            // the connection coming back reads again by itself
            if (!disposed && transport.isConnected()) retry = setTimeout(again, RETRY_MS);
            throw err;
        }
    };
    const again = () => {
        load().catch((err) => debugErr(`what ${panelId} shares`, err)); // quiet: what was read stands, and it is read again
    };

    const change = async (field: string, name: string, value: unknown) => {
        if (value !== null) {
            const problem = shapes[field]!.check(value, name, true);
            if (problem) throw new Error(`The shared "${field}" was not changed: ${problem}`);
        }
        const at = pendingKey(field, name);
        const mine = { value };
        pending.set(at, mine);
        show();
        try {
            await transport.call("shared:set", { panelId, field, name, value });
            // it stands; whatever changes it after this is heard
            const { [name]: _before, ...others } = read[field] ?? {};
            read = { ...read, [field]: value === null ? others : { ...others, [name]: value } };
        } finally {
            if (pending.get(at) === mine) pending.delete(at);
            show();
        }
    };

    const offEvent = transport.subscribeEvent(SHARED_EVENT, (payload) => {
        if (payload.panelId === panelId) again();
    });
    let lost = false;
    const onStatus = ({ connected }: { connected: boolean }) => {
        if (connected && lost) again();
        lost = !connected;
    };
    transport.onStatus(onStatus);
    transport.keepConnected();
    show();
    let first: Promise<void> | null = load();
    first.catch((err) => debugErr(`what ${panelId} shares`, err)); // quiet: ready() says why to whoever waits for it

    const field = (name: string): SharedField<unknown> => ({
        all: () => values[name] ?? {},
        get: (at) => (Object.hasOwn(values[name] ?? {}, at) ? values[name]![at] : undefined),
        set: (at, value) => change(name, at, value),
        delete: (at) => change(name, at, null),
    });
    return {
        fields: Object.fromEntries(Object.keys(shapes).map((name) => [name, field(name)])) as unknown as Shared<C>["fields"],
        ready: async () => {
            // one that failed is asked again
            const waiting = first ?? load();
            first = null;
            await waiting;
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        dispose: () => {
            disposed = true;
            clearTimeout(retry);
            listeners.clear();
            offEvent();
            transport.offStatus(onStatus);
        },
    };
}
