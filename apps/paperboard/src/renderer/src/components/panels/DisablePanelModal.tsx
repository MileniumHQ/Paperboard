import { createMemo, Show, type Component } from "solid-js";
import { createAction, PaperButton, PaperModal, PaperText } from "@mileniumhq/paperui";
import type { PanelPlace } from "./panelDialogs";
import { t } from "../../../../shared/lang";

/** A panel's copy on a computer, and what it runs there while that holds it. */
export interface DisableTarget {
    place: PanelPlace;
    running: number;
}

// Asked only when disabling a panel stops something it runs.
const DisablePanelModal: Component<{
    target: DisableTarget | null;
    onClose: () => void;
    /** disables it, stopping what it runs */
    onDisable: (place: PanelPlace) => Promise<void>;
}> = (props) => {
    const action = createAction();
    // its words stay while it fades out
    const target = createMemo<DisableTarget | null>((last) => props.target ?? last, null);
    const on = () => target()?.place.on ?? "";
    const close = () => {
        if (!action.busy()) props.onClose();
    };
    const disable = () => action.run(t("panels.disableFailed", { name: target()!.place.panel.name }), async () => {
        await props.onDisable(target()!.place);
        props.onClose();
    });
    return (
        <PaperModal
            open={props.target !== null}
            onClose={close}
            title={on() ? t("panels.disableTitleOn", { name: target()?.place.panel.name ?? "", computer: on() }) : t("panels.disableTitle", { name: target()?.place.panel.name ?? "" })}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={close} disabled={action.busy()}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="danger" onClick={() => void disable()} disabled={action.busy()}>
                        {action.busy() ? t("panels.disabling") : t("panels.disable")}
                    </PaperButton>
                </>
            }
        >
            <Show when={target()}>
                {(shown) => (
                    <PaperText preset="text">
                        {on() ? t("panels.runningThere", { count: shown().running }) : t("panels.running", { count: shown().running })}
                    </PaperText>
                )}
            </Show>
        </PaperModal>
    );
};

export default DisablePanelModal;
