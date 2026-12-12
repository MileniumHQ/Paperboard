import { Show, type Component } from "solid-js";
import { PaperButton, PaperIcon, showError } from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import { logToMain, shellApi } from "../../lib/shell";
import type { AppUpdateState } from "../../../../shared/appUpdate";
import type { UpdateQueueState } from "../../../../shared/updateQueue";
import UpdatesButton from "./UpdatesButton";
import { t } from "../../../../shared/lang";

export interface ShellControlsProps {
    updateState: AppUpdateState;
    onOpenUpdate: () => void;
    /** what Paperboard is updating, and what waits for something to stop */
    updateQueue: UpdateQueueState;
    onReleaseUpdate: (keys: string[]) => Promise<void>;
    getComputerId: () => string;
    /** the panel whose folder opens; none opens the computer's own */
    getPanelId: () => string | undefined;
    /** the host can open a computer's folder beside the person (AppProps.opensFolders), or it shows in a window here */
    opensFolders: boolean;
    /** shows the folder in a window of the shell; without it the host opens it */
    onShowFiles?: () => void;
}

// The shell's own controls, in the window's top corner whatever it shows.
const ShellControls: Component<ShellControlsProps> = (props) => {
    const handleFolder = () => {
        if (props.onShowFiles) return props.onShowFiles();
        const computerId = props.getComputerId();
        // Local: the panel's files dir (or .paperboard/ without one).
        // Remote: same, over WebDAV (root without one).
        const panelId = props.getPanelId();
        const failed = (message: string) => {
            logToMain("error", `Couldn't open the folder on computer "${computerId}":`, message);
            showError(t("shell.folderNotOpened"), message);
        };
        shellApi.openPanelFolder(computerId, panelId).then(
            (result) => {
                if (!result.opened) failed(result.error ?? t("shell.folderCouldntOpen"));
            },
            (err) => failed(errorMessage(err)),
        );
    };

    const update = () => (props.updateState.status === "failed" ? t("appUpdate.buttonFailed") : props.updateState.status === "manual" ? t("appUpdate.buttonAvailable") : t("appUpdate.restartToUpdate"));

    return (
        <>
            <Show when={props.opensFolders}>
                <PaperButton size="tiny" variant="text" icon title={t("shell.openFolder")} aria-label={t("shell.openFolder")} onClick={handleFolder}>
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
