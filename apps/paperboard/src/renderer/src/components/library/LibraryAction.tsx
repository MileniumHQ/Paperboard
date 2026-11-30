import { Show, type Component } from "solid-js";
import { PaperButton, PaperEffect, PaperIcon, PaperProgress } from "@mileniumhq/paperui";
import type { LibraryInstall, LibraryPanel } from "./library";
import styles from "./Library.module.css";

/** Install, the install's progress, then Open, in one place. */
const LibraryAction: Component<{
    panel: LibraryPanel;
    install?: LibraryInstall;
    onInstall: () => void;
    onOpen: () => void;
}> = (props) => {
    const installed = () => props.panel.installedOn !== undefined;
    return (
        <div class={styles.action}>
            <Show
                when={props.install}
                fallback={
                    <PaperEffect>
                        <PaperButton
                            size="large"
                            class={styles.actionButton}
                            variant={installed() ? "brand" : "primary"}
                            onClick={() => (installed() ? props.onOpen() : props.onInstall())}
                        >
                            <PaperIcon aria-hidden="true">{installed() ? "open_in_new" : "install_desktop"}</PaperIcon>
                            {installed() ? "Open" : "Install"}
                        </PaperButton>
                    </PaperEffect>
                }
            >
                {(install) => <PaperProgress value={install().percent ?? undefined} aria-label={`Installing ${props.panel.name}`} />}
            </Show>
        </div>
    );
};

export default LibraryAction;
