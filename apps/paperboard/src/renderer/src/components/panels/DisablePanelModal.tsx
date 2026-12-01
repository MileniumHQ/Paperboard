import { createMemo, Show, type Component } from "solid-js";
import { createAction, PaperButton, PaperModal, PaperText } from "@mileniumhq/paperui";
import type { PanelPlace } from "./panelDialogs";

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
    const where = () => target()?.place.where ?? "";
    const close = () => {
        if (!action.busy()) props.onClose();
    };
    const disable = () => action.run(`Couldn't disable ${target()!.place.panel.name}`, async () => {
        await props.onDisable(target()!.place);
        props.onClose();
    });
    return (
        <PaperModal
            open={props.target !== null}
            onClose={close}
            title={`Disable ${target()?.place.panel.name ?? ""}${where()}?`}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={close} disabled={action.busy()}>Cancel</PaperButton>
                    <PaperButton variant="danger" onClick={() => void disable()} disabled={action.busy()}>
                        {action.busy() ? "Disabling..." : "Disable"}
                    </PaperButton>
                </>
            }
        >
            <Show when={target()}>
                {(shown) => (
                    <PaperText preset="text">
                        It's running {shown().running === 1 ? "something" : `${shown().running} things`}{where() ? " there" : ""}, which {shown().running === 1 ? "stops" : "stop"}. Its settings and files stay.
                    </PaperText>
                )}
            </Show>
        </PaperModal>
    );
};

export default DisablePanelModal;
