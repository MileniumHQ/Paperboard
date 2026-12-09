import { blocksApi } from "./blocks";
import { PAGE_CALL_WAIT_MS } from "./blockCalls";
import { getPanelId, getTransport } from "./ipc";
import { STATE_EVENT, STATE_VALUE } from "./serviceCalls";
import { registerPanelHydrator } from "./panelHydration";
import { errorMessage } from "./errors";
import { problemsApi } from "./problems";
import { debugErr } from "./debug";

// the key of the problem a failed first read reports
const STATE_PROBLEM = "paperapi:state";

export interface PanelBridgeOptions<TState extends Record<string, any>> {
    panelId?: string;
    defaultState?: TState;
    /** the computer whose service is mirrored; the page's own when left out */
    computer?: string;
}

export function createPanelBridge<
    TState extends Record<string, any> = Record<string, any>,
>(options: PanelBridgeOptions<TState> = {}) {
    const panelId = options.panelId || getPanelId();
    const computer = options.computer;
    let localState: TState = { ...(options.defaultState || {}) } as TState;
    const listeners = new Set<(patch: Partial<TState>, full: TState) => void>();
    let status: { ready: boolean; error?: string } = { ready: false };
    // late answers lose: each read is numbered, an answer older than one
    // already applied is dropped, and a field a patch changed while a read
    // was out keeps the patch's value, which is newer than the read's
    let latestRead = 0;
    let appliedRead = 0;
    const patchedDuring = new Map<number, Set<string>>();
    // whether the first read's failure is shown as the panel's problem
    let problemShown = false;

    // the subscription is tearable: createPanelBridge returns dispose()
    const unsubscribeSync = blocksApi.onEvent(panelId, STATE_EVENT, (payload: any) => {
        if (payload?.state) {
            for (const keys of patchedDuring.values()) for (const key of Object.keys(payload.state)) keys.add(key);
            localState = { ...localState, ...payload.state };
            for (const cb of listeners) {
                cb(payload.state, localState);
            }
        }
    }, undefined, computer);

    const refreshState = async (): Promise<TState> => {
        const read = ++latestRead;
        const patched = new Set<string>();
        patchedDuring.set(read, patched);
        try {
            const fetched = await blocksApi.read<TState>(panelId, STATE_VALUE, undefined, { computer, timeoutMs: PAGE_CALL_WAIT_MS });
            if (fetched && typeof fetched === "object" && read > appliedRead) {
                appliedRead = read;
                status = { ready: true };
                if (problemShown) {
                    problemShown = false;
                    problemsApi.clear(panelId, STATE_PROBLEM);
                }
                const fresh = Object.fromEntries(Object.entries(fetched).filter(([key]) => !patched.has(key))) as Partial<TState>;
                localState = { ...localState, ...fresh };
                for (const cb of listeners) {
                    cb(fresh, localState);
                }
            }
        } catch (err) {
            // the caller hears it; the bridge keeps serving the last-known
            // (possibly default) state meanwhile
            if (read === latestRead) status = { ready: false, error: errorMessage(err) };
            throw err;
        } finally {
            patchedDuring.delete(read);
        }
        return localState;
    };

    // what changed while the connection was lost was pushed to nobody
    let wasLost = false;
    const transport = getTransport(computer);
    const onStatus = ({ connected }: { connected: boolean }) => {
        if (connected && wasLost) void refreshState().catch((err) => debugErr("a panel's state after a reconnect", err)); // quiet: the status says why, and the next reconnect reads again
        wasLost = !connected;
    };
    transport.onStatus(onStatus);

    // the page waits for its own computer's state, never for another's,
    // whose failure is that computer's to show
    const unregisterHydrator = computer === undefined ? registerPanelHydrator(panelId, refreshState) : () => {};
    // no button waits for the first read: a failure is the panel's problem,
    // shown by its name until a later read (the shell's readiness check, a
    // refresh) gets the state
    void refreshState().catch((err) => {
        // a later read that got the state already answered it
        if (appliedRead > 0 || computer !== undefined) return;
        problemShown = true;
        problemsApi.report(panelId, { key: STATE_PROBLEM, title: "The panel couldn't read its service's state", message: errorMessage(err) });
    });

    const onStateChange = (
        cb: (patch: Partial<TState>, full: TState) => void,
    ): (() => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
    };

    // teardown for the whole bridge: a bridge that outlives its component
    // must not keep its transport subscription or listeners alive
    const dispose = (): void => {
        unregisterHydrator();
        transport.offStatus(onStatus);
        unsubscribeSync();
        listeners.clear();
    };

    return {
        panelId,
        getStatus: () => ({ ...status }),
        getState: () => localState,
        refreshState,
        onStateChange,
        dispose,
    };
}
