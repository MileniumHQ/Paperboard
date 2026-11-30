import { Show, type Component } from "solid-js";
import { PaperButton, PaperIcon, showError } from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import { logToMain, shellApi } from "../../lib/shell";
import { isShellTab } from "../../lib/shellTabs";
import type { AppUpdateState } from "../../../../shared/appUpdate";
import type { UpdateQueueState } from "../../../../shared/updateQueue";
import UpdatesButton from "./UpdatesButton";

export interface ShellControlsProps {
    updateState: AppUpdateState;
    onOpenUpdate: () => void;
    /** what Paperboard is updating, and what waits for something to stop */
    updateQueue: UpdateQueueState;
    onReleaseUpdate: (keys: string[]) => Promise<void>;
    getComputerId: () => string;
    /** the tab whose folder opens; none opens the computer's own */
    getTab: () => string | undefined;
    /** the host can open a computer's folder beside the person (AppProps.opensFolders) */
    opensFolders: boolean;
}

// The shell's own controls: on the launcher, and at the end of the bar over what it opens.
const ShellControls: Component<ShellControlsProps> = (props) => {
    const handleFolder = () => {
        const computerId = props.getComputerId();
        const tab = props.getTab();
        // Local: the panel's files dir (or .paperboard/ without one).
        // Remote: same, over WebDAV (root without one).
        const panelId = tab === undefined || isShellTab(tab) ? undefined : tab;
        const failed = (message: string) => {
            logToMain("error", `Couldn't open the folder on computer "${computerId}":`, message);
            showError("Folder not opened", message);
        };
        shellApi.openPanelFolder(computerId, panelId).then(
            (result) => {
                if (!result.opened) failed(result.error ?? "The folder couldn't be opened.");
            },
            (err) => failed(errorMessage(err)),
        );
    };

    const update = () => (props.updateState.status === "failed" ? "Update failed" : props.updateState.status === "manual" ? "Update available" : "Restart to update");

    return (
        <>
            <Show when={props.opensFolders}>
                <PaperButton size="tiny" variant="text" icon title="Open folder" aria-label="Open folder" onClick={handleFolder}>
                    <PaperIcon>folder_open</PaperIcon>
                </PaperButton>
            </Show>
            <UpdatesButton state={props.updateQueue} onRelease={props.onReleaseUpdate} />
            <Show when={["ready", "failed", "manual"].includes(props.updateState.status)}>
                <PaperButton size="tiny" variant={props.updateState.status === "failed" ? "danger" : undefined} onClick={() => props.onOpenUpdate()}>
                    {update()}
                </PaperButton>
            </Show>
        </>
    );
};

export default ShellControls;
