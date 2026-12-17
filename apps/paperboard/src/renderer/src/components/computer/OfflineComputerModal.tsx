import { type Component, createEffect, on, Show } from "solid-js";
import { PaperError, PaperButton, PaperIcon, PaperModal } from "@mileniumhq/paperui";
import { computerAddress, type ComputerInfo } from "../../lib/shell";
import { createReachCheck } from "../../lib/reachCheck";
import { t } from "../../../../shared/lang";

export interface OfflineComputerModalProps {
    computer?: ComputerInfo;
    open: boolean;
    onClose: () => void;
    /** User chose to forget the unreachable computer; absent where the host can't remove computers. */
    onForget?: () => void;
    /** Try Again reached it: the caller reconnects to it */
    onReconnectSuccess: () => void;
}

// Explicit choice when a paired computer can't be reached; stays mounted so
// PaperModal animations play normally.
export const OfflineComputerModal: Component<OfflineComputerModalProps> = (
    props,
) => {
    const reach = createReachCheck();
    const attemptReconnect = async () => {
        const target = props.computer;
        if (target && (await reach.check(target))) props.onReconnectSuccess();
    };

    // The dialog opens on the answer of the probe that found the computer
    // unreachable, so it shows that answer instead of asking again; Try
    // Again probes. Opened for another computer (it stays mounted), it shows
    // that computer's answer; closed, a probe still out is moot.
    createEffect(
        on(
            () => (props.open ? props.computer?.id : undefined),
            (id) => reach.reset(id ? (props.computer?.status?.error ?? null) : null),
        ),
    );

    return (
        <PaperModal
            open={props.open}
            onClose={props.onClose}
            title={t("offlineComputer.title", { name: props.computer?.name ?? t("offlineComputer.computer") })}
            size="small"
            footer={
                <>
                    <Show when={props.onForget}>
                        {(forget) => (
                            <PaperButton variant="danger" onClick={() => forget()()}>
                                {t("computerSettings.remove")}
                            </PaperButton>
                        )}
                    </Show>
                    <PaperButton disabled={reach.checking()} onClick={attemptReconnect}>
                        <PaperIcon>restart_alt</PaperIcon>
                        {reach.checking() ? t("computerSettings.checking") : t("offlineComputer.tryAgain")}
                    </PaperButton>
                </>
            }
        >
            {/* why the last look found nothing, and where it looked; Try Again looks again */}
            <Show when={props.computer}>
                {(computer) => (
                    <Show when={reach.error()}>
                        {(why) => (
                            <PaperError
                                title={t("offlineComputer.reachFailed", { name: computer().name, address: computerAddress(computer(), { inSentence: true }) })}
                                error={why()}
                            />
                        )}
                    </Show>
                )}
            </Show>
        </PaperModal>
    );
};

export default OfflineComputerModal;
