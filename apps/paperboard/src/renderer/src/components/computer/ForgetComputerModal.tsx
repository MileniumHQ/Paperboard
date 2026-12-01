import type { Component } from "solid-js";
import { createAction, PaperButton, PaperModal, PaperText } from "@mileniumhq/paperui";
import { needsPairing } from "./ComputerState";
import { logToMain, type ComputerInfo } from "../../lib/shell";

export interface ForgetComputerModalProps {
    /** the computer being forgotten; undefined closes the dialog */
    computer?: ComputerInfo;
    onClose: () => void;
    /** forgets it; a rejection keeps the dialog open, a toast saying why */
    onForget: (computerId: string) => Promise<void>;
}

// The one Remove Computer dialog, from Settings and the can't-reach dialog.
// Each opening starts clean.
const ForgetComputerModal: Component<ForgetComputerModalProps> = (props) => {
    const action = createAction();
    const forgetting = action.busy;

    const close = () => {
        if (!forgetting()) props.onClose();
    };

    const forget = async () => {
        const computer = props.computer;
        if (!computer || forgetting()) return;
        await action.run("Couldn't remove this computer", async () => {
            try {
                await props.onForget(computer.id);
                props.onClose();
            } catch (err) {
                logToMain("error", "Failed to remove computer:", err);
                throw err;
            }
        });
    };

    return (
        <PaperModal
            open={Boolean(props.computer)}
            onClose={close}
            title={`Remove ${props.computer?.name ?? "this computer"}?`}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={close} disabled={forgetting()}>
                        Cancel
                    </PaperButton>
                    <PaperButton variant="danger" disabled={forgetting()} onClick={() => void forget()}>
                        {forgetting() ? "Removing..." : "Remove Computer"}
                    </PaperButton>
                </>
            }
        >
            <PaperText preset="text">
                Are you sure you want to remove <strong>{props.computer?.name ?? "this computer"}</strong>? {props.computer && needsPairing(props.computer) ? "It can't be used from here anymore." : "It and all of your other computers stop reaching each other."} Its panels keep their data.
            </PaperText>
        </PaperModal>
    );
};

export default ForgetComputerModal;
