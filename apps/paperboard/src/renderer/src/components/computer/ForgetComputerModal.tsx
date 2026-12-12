import type { Component } from "solid-js";
import { createAction, PaperButton, PaperModal, PaperText } from "@mileniumhq/paperui";
import { needsPairing, shortAddress } from "./ComputerState";
import { logToMain, type ComputerInfo } from "../../lib/shell";
import { t } from "../../../../shared/lang";

export interface ForgetComputerModalProps {
    /** the computer being forgotten; undefined closes the dialog */
    computer?: ComputerInfo;
    /** another computer has its name: it's told apart by its address */
    sharesName?: boolean;
    onClose: () => void;
    /** forgets it; a rejection keeps the dialog open, a toast saying why */
    onForget: (computerId: string) => Promise<void>;
}

// The one Remove Computer dialog, from Settings and the can't-reach dialog.
// Each opening starts clean.
const ForgetComputerModal: Component<ForgetComputerModalProps> = (props) => {
    const action = createAction();
    const forgetting = action.busy;

    const named = () => {
        const computer = props.computer;
        if (!computer) return "this computer";
        return props.sharesName ? `${computer.name} (${shortAddress(computer)})` : computer.name;
    };

    const close = () => {
        if (!forgetting()) props.onClose();
    };

    const forget = async () => {
        const computer = props.computer;
        if (!computer || forgetting()) return;
        await action.run(t("forgetComputer.failed"), async () => {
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
            title={t("forgetComputer.title", { name: named() })}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={close} disabled={forgetting()}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperButton variant="danger" disabled={forgetting()} onClick={() => void forget()}>
                        {forgetting() ? t("forgetComputer.removing") : t("computerSettings.remove")}
                    </PaperButton>
                </>
            }
        >
            <PaperText preset="text">
                {props.computer && needsPairing(props.computer)
                    ? t.parts("forgetComputer.bodyUnpaired", { name: <strong>{named()}</strong> })
                    : t.parts("forgetComputer.body", { name: <strong>{named()}</strong> })}
            </PaperText>
        </PaperModal>
    );
};

export default ForgetComputerModal;
