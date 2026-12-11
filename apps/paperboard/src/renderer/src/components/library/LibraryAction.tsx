import { createEffect, on, Show, type Component } from "solid-js";
import { PaperButton, PaperEffect, PaperIcon, PaperProgress } from "@mileniumhq/paperui";
import type { LibraryInstall, LibraryPanel } from "./library";
import styles from "./Library.module.css";
import { t } from "../../../../shared/lang";

/** Add, how far that is, then Open, in one place. */
const LibraryAction: Component<{
    panel: LibraryPanel;
    install?: LibraryInstall;
    onInstall: () => void;
    onOpen: () => void;
}> = (props) => {
    const installed = () => props.panel.installedOn !== undefined;
    // the lift's shadow is the button's own color
    const variant = () => (installed() ? "brand" : "primary");
    // the pressed button goes for the progress, and comes back after it: focus stays in this place
    let place: HTMLDivElement | undefined;
    createEffect(on(() => props.install !== undefined, (adding) => {
        if (adding && document.activeElement === document.body) place?.focus({ preventScroll: true });
        else if (!adding && document.activeElement === place) place?.querySelector("button")?.focus({ preventScroll: true });
    }, { defer: true }));
    return (
        <div ref={place} class={styles.action} tabIndex={-1}>
            <Show
                when={props.install}
                fallback={
                    <PaperEffect variant={variant()}>
                        <PaperButton
                            size="large"
                            class={styles.actionButton}
                            variant={variant()}
                            onClick={() => (installed() ? props.onOpen() : props.onInstall())}
                        >
                            <PaperIcon aria-hidden="true">{installed() ? "open_in_new" : "add"}</PaperIcon>
                            {installed() ? t("library.open") : t("library.add")}
                        </PaperButton>
                    </PaperEffect>
                }
            >
                {(install) => <PaperProgress value={install().percent ?? undefined} aria-label={t("library.adding", { name: props.panel.name })} />}
            </Show>
        </div>
    );
};

export default LibraryAction;
