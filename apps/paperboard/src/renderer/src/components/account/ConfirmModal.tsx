import type { JSX } from "solid-js";
import { createAction, PaperButton, PaperFlex, PaperModal } from "@mileniumhq/paperui";
import { t } from "../../../../shared/lang";

// The Account menu's "are you sure": what happens, said plainly, and a
// confirm that is busy until it went through. A failure is a toast and the
// dialog stays, so it can be tried again; it closes once it went through.
export default function ConfirmModal(props: {
    open: boolean;
    onClose: () => void;
    title: string;
    confirm: string;
    /** the button that backs out, when "Cancel" would read like the action */
    dismiss?: string;
    /** what the action is called when it didn't happen */
    failure: string;
    danger?: boolean;
    /** resolves false when the person backed out (closed the passkey prompt): the dialog stays */
    onConfirm: () => Promise<boolean | void>;
    children: JSX.Element;
}) {
    const action = createAction();
    const confirm = async () => {
        let went = false;
        const ran = await action.run(props.failure, async () => {
            went = (await props.onConfirm()) !== false;
        });
        if (ran && went) props.onClose();
    };
    return (
        <PaperModal
            open={props.open}
            onClose={() => props.onClose()}
            title={props.title}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" disabled={action.busy()} onClick={() => props.onClose()}>
                        {props.dismiss ?? t("common.cancel")}
                    </PaperButton>
                    <PaperButton variant={props.danger ? "danger" : "primary"} busy={action.busy()} onClick={() => void confirm()}>
                        {props.confirm}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="half">
                {props.children}
            </PaperFlex>
        </PaperModal>
    );
}
