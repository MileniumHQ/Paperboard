import { type Component, Show } from "solid-js";
import { PaperError, PaperFlex, PaperText, PaperButton, PaperIcon } from "@mileniumhq/paperui";
import styles from "./ConnectionLostOverlay.module.css";
import { computerAddress, type ComputerInfo } from "../../lib/shell";
import { createReachCheck } from "../../lib/reachCheck";
import { t } from "../../../../shared/lang";

export interface ConnectionLostOverlayProps {
    computer: ComputerInfo;
    /** the whole screen, not just the computer's area: nothing else of the computer shows */
    fullScreen?: boolean;
    /** Attempt Reconnect reached it: the caller reconnects to it */
    onReconnectSuccess: () => void;
}

export const ConnectionLostOverlay: Component<ConnectionLostOverlayProps> = (
    props,
) => {
    const reach = createReachCheck();
    const handleReconnect = async () => {
        if (!reach.checking() && (await reach.check(props.computer))) props.onReconnectSuccess();
    };

    return (
        <PaperFlex
            center
            direction="column"
            gap="full"
            class={styles.overlay}
            classList={{ [styles.fullScreen]: Boolean(props.fullScreen) }}
            role="alert"
        >
            <PaperFlex center direction="column" gap="half">
                <PaperIcon class={styles.icon}>
                    cloud_off
                </PaperIcon>
                <PaperText preset="title">
                    {t("connectionLost.title")}
                </PaperText>
                <PaperText preset="text" class={styles.message}>
                    {t.parts("connectionLost.message", {
                        name: <strong>{props.computer.name}</strong>,
                        address: computerAddress(props.computer, { inSentence: true }),
                    })}
                </PaperText>
                <Show when={props.computer.status?.error}>
                    <PaperText preset="hint" class={styles.message}>
                        {props.computer.status?.error}
                    </PaperText>
                </Show>
            </PaperFlex>

            {/* why the last Attempt Reconnect found nothing */}
            <Show when={reach.error()}>
                {(why) => (
                    <div class={styles.failure}>
                        <PaperError alert title={t("connectionLost.reachFailed")} error={why()} />
                    </div>
                )}
            </Show>

            <PaperFlex center direction="column" gap="half">
                <PaperButton size="tiny"
                    disabled={reach.checking()}
                    onClick={handleReconnect}>
                    <PaperIcon>restart_alt</PaperIcon>
                    {reach.checking() ? t("connectionLost.reconnecting") : t("connectionLost.reconnect")}
                </PaperButton>
            </PaperFlex>
        </PaperFlex>
    );
};

export default ConnectionLostOverlay;
