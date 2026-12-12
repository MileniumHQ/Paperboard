import { type Component, type JSX, onMount, Show } from "solid-js";
import { flyFrom, PaperError, PaperProgress, PaperText } from "@mileniumhq/paperui";
import motion from "../../motion/opening.module.css";
import styles from "./frame.module.css";
import { t } from "../../../../shared/lang";

export interface LoadingOverlayProps {
    /** the icon of what is loading, in the middle */
    icon: JSX.Element;
    /** where on screen it was opened from: the icon flies in from there */
    from?: DOMRectReadOnly;
    /** the icon is in the middle (at once without `from`) */
    onArrived?: () => void;
    /** accessible name for the bar; never rendered as visible text */
    label?: string;
    /** said under the bar while it takes longer than it should */
    note?: string;
    /** when set, replaces the bar with the failure and its recovery */
    error?: string;
    /** what failed, as "Couldn't …", over the failure's reason */
    errorTitle?: string;
    retryLabel?: string;
    onRetry?: () => void;
}

// The loading surface a panel sits behind until it is loaded and painted.
// The icon holds the middle with the bar under it; a failure moves it up and
// says why in the bar's place.
const LoadingOverlay: Component<LoadingOverlayProps> = (props) => {
    let icon: HTMLDivElement | undefined;
    onMount(() => {
        const from = props.from;
        if (!from || !icon) {
            props.onArrived?.();
            return;
        }
        void flyFrom(icon, from, { speed: "medium" }).then(() => props.onArrived?.());
    });
    return (
        <div class={styles.overlay}>
            <div class={`${styles.stage} ${motion.stage}`} classList={{ [motion.failed]: Boolean(props.error) }}>
                <div ref={icon} class={styles.stageIcon}>{props.icon}</div>
                <div class={styles.stageFoot}>
                    <Show
                        when={props.error}
                        fallback={
                            <>
                                <PaperProgress aria-label={props.label ?? t("loadingOverlay.loading")} class={`${styles.overlayProgress} ${motion.progress}`} />
                                <Show when={props.note}>
                                    {(note) => <PaperText preset="hint" role="status">{note()}</PaperText>}
                                </Show>
                            </>
                        }
                    >
                        {(error) => (
                            <div class={`${styles.overlayError} ${motion.error}`}>
                                <PaperError
                                    fill
                                    alert
                                    title={props.errorTitle ?? t("loadingOverlay.loadFailed")}
                                    error={error()}
                                    action={props.onRetry ? { label: props.retryLabel ?? t("loadingOverlay.reload"), onClick: props.onRetry } : undefined}
                                />
                            </div>
                        )}
                    </Show>
                </div>
            </div>
        </div>
    );
};

export default LoadingOverlay;
