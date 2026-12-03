import { createMemo, type Component } from "solid-js";
import { createAction, PaperButton, PaperModal, PaperText } from "@mileniumhq/paperui";
import type { PanelPlace } from "./panelDialogs";

// What opening a disabled panel shows in its place.
const EnablePanelModal: Component<{
    place: PanelPlace | null;
    onClose: () => void;
    /** enables it and opens it */
    onEnable: (place: PanelPlace) => Promise<void>;
}> = (props) => {
    const action = createAction();
    // its words stay while it fades out
    const place = createMemo<PanelPlace | null>((last) => props.place ?? last, null);
    const name = () => place()?.panel.name ?? "";
    const close = () => {
        if (!action.busy()) props.onClose();
    };
    const enable = () => action.run(`Couldn't enable ${name()}`, async () => {
        await props.onEnable(place()!);
        props.onClose();
    });
    return (
        <PaperModal
            open={props.place !== null}
            onClose={close}
            title={`${name()} is disabled${place()?.where ?? ""}`}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={close} disabled={action.busy()}>Cancel</PaperButton>
                    <PaperButton variant="primary" onClick={() => void enable()} disabled={action.busy()}>
                        {action.busy() ? "Enabling..." : "Enable"}
                    </PaperButton>
                </>
            }
        >
            <PaperText preset="text">Nothing of it runs{place()?.where ? " there" : ""} until you enable it. Its settings and files are as you left them.</PaperText>
        </PaperModal>
    );
};

export default EnablePanelModal;
