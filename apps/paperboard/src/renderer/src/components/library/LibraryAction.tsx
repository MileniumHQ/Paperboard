import { Show, type Component } from "solid-js";
import { PaperButton, PaperProgress } from "@mileniumhq/paperui";
import type { LibraryInstall, LibraryPanel } from "./library";
import styles from "./Library.module.css";

/** Get, the install's progress, then Open, in one place. */
const LibraryAction: Component<{
    panel: LibraryPanel;
    install?: LibraryInstall;
    large?: boolean;
    onInstall: () => void;
    onOpen: (button: HTMLElement) => void;
}> = (props) => (
    <div class={styles.action}>
        <Show
            when={props.install}
            fallback={
                <PaperButton
                    size={props.large ? "medium" : "small"}
                    fullWidth
                    variant={props.panel.installedOn && !props.large ? "outline" : "primary"}
                    aria-label={`${props.panel.installedOn ? "Open" : "Get"} ${props.panel.name}`}
                    onClick={(event: MouseEvent) => {
                        if (props.panel.installedOn) props.onOpen((event.currentTarget as HTMLElement).closest<HTMLElement>(`.${styles.action}`)!);
                        else props.onInstall();
                    }}
                >
                    {props.panel.installedOn ? "Open" : "Get"}
                </PaperButton>
            }
        >
            {(install) => <PaperProgress value={install().percent ?? undefined} aria-label={`Installing ${props.panel.name}`} />}
        </Show>
    </div>
);

export default LibraryAction;
