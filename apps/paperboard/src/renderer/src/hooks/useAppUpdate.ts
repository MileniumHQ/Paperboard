import { createSignal, onMount } from "solid-js";
import { initialAppUpdateState, type AppUpdateState } from "../../../shared/appUpdate";
import { isBrowserShell, shellIpc, subscribeRevisioned } from "../lib/shell";
import { errorMessage } from "@mileniumhq/paperapi";
import { t } from "../../../shared/lang";

/** looks for updates to everything now, and resolves with what that came to; the update list shows each one as it runs */
export const checkForUpdates = () => shellIpc().invoke("update-check");

const DIALOG_STATUSES: AppUpdateState["status"][] = ["failed", "manual", "ready"];

export function useAppUpdate() {
    const [state, setState] = createSignal<AppUpdateState>({ ...initialAppUpdateState });
    const [open, setOpen] = createSignal(false);
    onMount(() => {
        if (isBrowserShell()) return;
        const accept = (next: AppUpdateState) => {
            if ((next.status === "failed" || next.status === "manual") && state().status !== next.status) setOpen(true);
            // the dialog shows a failure, a manual update or one ready to install; a
            // download in progress is the update list's, so a new attempt closes it
            if (!DIALOG_STATUSES.includes(next.status)) setOpen(false);
            setState(next);
        };
        const ipc = shellIpc();
        subscribeRevisioned(() => ipc.invoke("app-update-state"), (listener) => ipc.on("app-update-state", listener), state, accept, (err) =>
            accept({ ...state(), status: "failed", error: t("appUpdate.statusFailed", { reason: errorMessage(err) }) }),
        );
    });
    return { state, open, setOpen };
}
