import { createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { computersApi, logToMain, type ComputerInfo } from "../lib/shell";
import { DAEMON_PORT } from "../lib/daemonPort";

// the computers, as main lists them
export function useComputers() {
    // Kept as a store reconciled by id: each push from main is a fresh list,
    // and replacing the array would hand every <For> new objects, so each
    // computer's settings page and open dialogs would be torn down and
    // rebuilt on every rename or reconnect attempt.
    // Reconciled, a computer stays the same object and only what changed
    // notifies.
    const [computerList, setComputerList] = createStore<ComputerInfo[]>([
        {
            id: "local",
            name: "This Computer",
            icon: "computer",
            host: "127.0.0.1",
            port: DAEMON_PORT,
            isLocal: true,
            // unknown until refresh probes daemon
            status: {
                connected: false,
                isRemote: false,
                host: "127.0.0.1",
                port: DAEMON_PORT,
            },
        },
    ]);
    const computers = () => computerList;
    /** takes the list as it is now, keeping each computer's object */
    const setComputers = (list: readonly ComputerInfo[]) =>
        setComputerList(reconcile(list.map((computer) => copyOf(computer)), { key: "id" }));
    const [offlineTarget, setOfflineTarget] =
        createSignal<ComputerInfo | null>(null);
    // the list didn't load: the launcher says so with a retry
    const [computersLoadFailed, setComputersLoadFailed] =
        createSignal<boolean>(false);
    // the list above is a placeholder until the first load answers
    const [computersLoaded, setComputersLoaded] = createSignal<boolean>(false);

    const apply = (data: { computers: ComputerInfo[] }) => {
        setComputers(data.computers);
        setComputersLoadFailed(false);
        setComputersLoaded(true);
    };

    // Main pushes the whole list after every change, so the latest push is
    // always the current list. A list asked for before a push arrived may
    // answer after it (browser mode's pushes and replies travel separately),
    // and its older list must not undo what the push said.
    let pushes = 0;

    const refreshComputers = async () => {
        const pushesBefore = pushes;
        try {
            const data = await computersApi.list();
            if (pushes !== pushesBefore) return;
            apply(data);
        } catch (err) {
            logToMain("error", "Failed to load the computers:", err);
            if (pushes !== pushesBefore) return;
            setComputersLoadFailed(true);
        }
    };

    const subscribeComputerChanges = () =>
        computersApi.onChanged((data) => {
            pushes++;
            apply(data);
        });

    return {
        computers,
        offlineTarget,
        setOfflineTarget,
        refreshComputers,
        subscribeComputerChanges,
        computersLoadFailed,
        computersLoaded,
    };
}

// the store keeps the objects it is given, so it gets its own copies
function copyOf(computer: ComputerInfo): ComputerInfo {
    return { ...computer, status: { ...computer.status } };
}

export type { ComputerInfo };
