// The thin bar over a view's files: where you are, as a path whose parts go
// there (and take what's dropped on them), how the files show, and what the
// view puts after that.
import { createSignal, Index, Show, type ParentProps } from "solid-js";
import { createHostBars, PaperButton, PaperFlex, PaperIcon, PaperText, type PaperFileViewMode } from "@mileniumhq/paperui";
import styles from "./Browser.module.css";

export type ViewMode = PaperFileViewMode;
const MODE_KEY = "drive:view";

function savedMode(): ViewMode {
    try {
        return localStorage.getItem(MODE_KEY) === "list" ? "list" : "icons";
    } catch (err) {
        // quiet: a page without storage starts in icons, as a new one does
        console.warn("[drive] the view mode couldn't be read:", err);
        return "icons";
    }
}

/** How files show, for every view of the page. */
export function createViewMode() {
    const [mode, setMode] = createSignal<ViewMode>(savedMode());
    const choose = (next: ViewMode) => {
        setMode(next);
        try {
            localStorage.setItem(MODE_KEY, next);
        } catch (err) {
            // quiet: the view still switches; only the next visit forgets it
            console.warn("[drive] the view mode couldn't be saved:", err);
        }
    };
    return [mode, choose] as const;
}

export interface Crumb {
    path: string;
    label: string;
}

export interface ViewBarProps {
    /** from the top to the folder shown */
    crumbs: readonly Crumb[];
    onGo: (path: string) => void;
    mode: ViewMode;
    onMode: (mode: ViewMode) => void;
    /** what makes the path's parts take drops, when they do */
    drops?: { handlers: (path: string) => object; isOver: (path: string) => boolean; dragging: () => boolean };
}

export default function ViewBar(props: ParentProps<ViewBarProps>) {
    // the app's bar has the path, so it shows here only to take what is dragged
    const hostBars = createHostBars();
    const atTop = () => props.crumbs.length === 1;
    const last = () => props.crumbs[props.crumbs.length - 1];
    return (
        <PaperFlex direction="row" align="center" gap="half" class={styles.bar} classList={{ [styles.atTop]: atTop(), [styles.named]: hostBars() && !props.drops?.dragging() }}>
            <PaperButton
                icon
                variant="text"
                size="small"
                class={styles.up}
                aria-label="Enclosing folder"
                title="Enclosing folder"
                disabled={atTop()}
                onClick={() => !atTop() && props.onGo(props.crumbs[props.crumbs.length - 2].path)}
            >
                chevron_left
            </PaperButton>
            <nav class={styles.crumbs} aria-label="Folder path">
                <Index each={props.crumbs}>
                    {(crumb, i) => (
                        <>
                            <Show when={i > 0}>
                                <PaperIcon class={styles.crumbSep} aria-hidden="true">
                                    chevron_right
                                </PaperIcon>
                            </Show>
                            <PaperButton
                                variant="text"
                                size="small"
                                class={styles.crumb}
                                classList={{ [styles.current]: crumb().path === last().path, [styles.dropHere]: props.drops?.isOver(crumb().path) }}
                                aria-current={crumb().path === last().path ? "location" : undefined}
                                onClick={() => props.onGo(crumb().path)}
                                {...(props.drops?.handlers(crumb().path) ?? {})}
                            >
                                {crumb().label}
                            </PaperButton>
                        </>
                    )}
                </Index>
            </nav>
            <PaperText preset="label" truncate class={styles.title}>
                {last().label}
            </PaperText>
            <PaperFlex direction="row" align="center" gap="none" class={styles.modes} role="group" aria-label="View">
                <PaperButton icon size="small" variant={props.mode === "icons" ? undefined : "text"} aria-pressed={props.mode === "icons"} aria-label="As icons" title="As icons" onClick={() => props.onMode("icons")}>
                    grid_view
                </PaperButton>
                <PaperButton icon size="small" variant={props.mode === "list" ? undefined : "text"} aria-pressed={props.mode === "list"} aria-label="As list" title="As list" onClick={() => props.onMode("list")}>
                    view_list
                </PaperButton>
            </PaperFlex>
            {props.children}
        </PaperFlex>
    );
}
