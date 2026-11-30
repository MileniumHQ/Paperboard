import { type Component, type JSX, onMount, Show } from "solid-js";
import { flyFrom, PaperError, PaperProgress, PaperText } from "@mileniumhq/paperui";
import styles from "./frame.module.css";

export interface LoadingOverlayProps {
    /** the icon of what is loading, in the middle */
    icon: JSX.Element;
    /** where on screen it was opened from: the icon flies in from there */
    from?: DOMRectReadOnly;
    /** the icon is in the middle (at once without `from`) */
    onArrived?: () => void;
    /** accessible name for the bar; never rendered as visible text */
    label?: string;
    /** under the failure */
    detail?: string;
    /** when set, replaces the bar with the failure and its recovery */
    error?: string;
    /** what failed, as "Couldn't …", over the failure's reason */
    errorTitle?: string;
    retryLabel?: string;
    onRetry?: () => void;
}

// The one loading surface for shell-owned frames: panels and the panel
// library both sit behind this until their content is loaded and painted.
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
        <div class={styles.overlay} classList={{ [styles.failed]: Boolean(props.error) }}>
            <div class={styles.stage}>
                <div ref={icon} class={styles.stageIcon}>{props.icon}</div>
                <div class={styles.stageFoot}>
                    <Show
                        when={props.error}
                        fallback={<PaperProgress aria-label={props.label ?? "Loading"} class={styles.overlayProgress} />}
                    >
                        {(error) => (
                            <div class={styles.overlayError}>
                                <PaperError
                                    fill
                                    alert
                                    title={props.errorTitle ?? "Couldn't load"}
                                    error={error()}
                                    action={props.onRetry ? { label: props.retryLabel ?? "Reload", onClick: props.onRetry } : undefined}
                                />
                                <Show when={props.detail}>
                                    <PaperText preset="hint">{props.detail}</PaperText>
                                </Show>
                            </div>
                        )}
                    </Show>
                </div>
            </div>
        </div>
    );
};

export default LoadingOverlay;
