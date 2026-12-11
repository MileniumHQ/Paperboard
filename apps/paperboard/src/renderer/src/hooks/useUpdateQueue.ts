import { createSignal, onMount } from "solid-js";
import { showError, showToast } from "@mileniumhq/paperui";
import { initialUpdateQueueState, type UpdateItem, type UpdateQueueState } from "../../../shared/updateQueue";
import { isBrowserShell, shellIpc, subscribeRevisioned } from "../lib/shell";
import { t } from "../../../shared/lang";

/** an update's name, with the computer it ran on unless that is this one */
export function updateName(item: { name: string; computerName: string | null }): string {
    return item.computerName ? t("updates.nameOn", { name: item.name, computer: item.computerName }) : item.name;
}

/**
 * The update queue main runs: what is updating, what is held back, and
 * Stop and update. A failure, or an update that waits for a restart, is
 * said in a toast as it happens.
 */
export function useUpdateQueue() {
    const [state, setState] = createSignal<UpdateQueueState>({ ...initialUpdateQueueState });
    // what each item was when last seen, so each outcome is told once
    const seen = new Map<string, UpdateItem["status"]>();
    let lastCheckError: string | null = null;
    let lastHoldsError: string | null = null;

    const tellFailures = (next: UpdateQueueState) => {
        for (const item of next.items) {
            if (item.status === "failed" && seen.get(item.key) !== "failed") {
                showToast({
                    variant: "danger",
                    title: item.computerName ? t("updates.failedOn", { name: item.name, computer: item.computerName }) : t("updates.failed", { name: item.name }),
                    message: item.error ?? undefined,
                });
            }
            if (item.status === "awaiting-restart" && seen.get(item.key) !== "awaiting-restart") {
                showToast({
                    variant: "warning",
                    title: t("updates.restartToFinish", { name: updateName(item) }),
                    message: t("updates.versionInstalled", { version: item.version }),
                });
            }
            seen.set(item.key, item.status);
        }
        if (next.checkError && next.checkError !== lastCheckError) {
            showError(t("updates.checkFailed"), next.checkError);
        }
        lastCheckError = next.checkError;
        if (next.holdsError && next.holdsError !== lastHoldsError) {
            showError(t("updates.holdsFailed"), next.holdsError);
        }
        lastHoldsError = next.holdsError;
    };

    onMount(() => {
        // browser mode runs no updates: they happen when Paperboard next runs as a window
        if (isBrowserShell()) return;
        const ipc = shellIpc();
        subscribeRevisioned(
            () => ipc.invoke("update-queue"),
            (listener) => ipc.on("update-queue", listener),
            state,
            (next) => {
                tellFailures(next);
                setState(next);
            },
            (err) => showError(t("updates.listFailed"), err),
        );
    });

    /** Stop and update, for held updates on one computer: rejects with why it could not run */
    const release = (keys: string[]) => shellIpc().invoke("update-release", { keys });

    return { state, release };
}
