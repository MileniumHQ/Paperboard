// The thin bar over a view's files: where you are, as a path whose parts go
// there (and take what's dropped on them), how the files show, and what the
// view puts after that.
import { createSignal, For, Index, Show, type ParentProps } from "solid-js";
import { createHostBars, PaperButton, PaperContextMenu, PaperContextMenuItem, PaperFlex, PaperIcon, PaperSeparator, PaperText, useContextMenuState, type PaperFileViewMode, type PaperFileViewSort, type PaperFileViewSortKey } from "@mileniumhq/paperui";
import styles from "./Browser.module.css";

export type ViewMode = PaperFileViewMode;
const MODE_KEY = "drive:view";
const FOUND_MODE_KEY = "drive:found-view";

function savedMode(key: string, fallback: ViewMode): ViewMode {
    try {
        const stored = localStorage.getItem(key);
        return stored === "list" || stored === "icons" ? stored : fallback;
    } catch (err) {
        // quiet: a page without storage starts with the default view mode, as a new one does
        console.warn("[drive] the view mode couldn't be read:", err);
        return fallback;
    }
}

function createStoredViewMode(key: string, fallback: ViewMode) {
    const [mode, setMode] = createSignal<ViewMode>(savedMode(key, fallback));
    const choose = (next: ViewMode) => {
        setMode(next);
        try {
            localStorage.setItem(key, next);
        } catch (err) {
            // quiet: the view still switches; only the next visit forgets it
            console.warn("[drive] the view mode couldn't be saved:", err);
        }
    };
    return [mode, choose] as const;
}

/** How folder views show files: icons by default. */
export const createViewMode = () => createStoredViewMode(MODE_KEY, "icons");

/** How cross-folder views (Search, Recents, Starred) show files: list by default so each item's folder and computer are visible. */
export const createFoundViewMode = () => createStoredViewMode(FOUND_MODE_KEY, "list");

const SORTS: Record<PaperFileViewSortKey, string> = { name: "Name", modified: "Modified", size: "Size", kind: "Kind" };
const KEYS = Object.keys(SORTS) as PaperFileViewSortKey[];
/** the newest and the biggest come first, as a column's head does it */
const firstDir = (key: PaperFileViewSortKey) => (key === "modified" || key === "size" ? -1 : 1);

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
    sort: PaperFileViewSort;
    onSort: (sort: PaperFileViewSort) => void;
    /** what the view's date is; "Modified" by default */
    dateLabel?: string;
    /** it is in a window over the page, which the app's bar says nothing of */
    inWindow?: boolean;
    /** what makes the path's parts take drops, when they do */
    drops?: { handlers: (path: string) => object; isOver: (path: string) => boolean; dragging: () => boolean };
}

export default function ViewBar(props: ParentProps<ViewBarProps>) {
    // the app's bar has the path, so it shows here only to take what is dragged
    const hostBars = createHostBars();
    const menu = useContextMenuState();
    const atTop = () => props.crumbs.length === 1;
    const last = () => props.crumbs[props.crumbs.length - 1];
    return (
        <PaperFlex direction="row" align="center" gap="half" class={styles.bar} classList={{ [styles.atTop]: atTop(), [styles.named]: hostBars() && !props.inWindow && !props.drops?.dragging() }}>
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
            <PaperButton icon variant="text" size="small" aria-label="Sort by" title="Sort by" aria-haspopup="menu" onClick={(e) => menu.openBelow(e.currentTarget, { align: "right" })}>
                swap_vert
            </PaperButton>
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <For each={KEYS}>
                    {(key) => (
                        <PaperContextMenuItem checked={props.sort.key === key} onClick={() => props.onSort({ key, dir: props.sort.key === key ? props.sort.dir : firstDir(key) })}>
                            {key === "modified" && props.dateLabel ? props.dateLabel : SORTS[key]}
                        </PaperContextMenuItem>
                    )}
                </For>
                <PaperSeparator />
                <PaperContextMenuItem checked={props.sort.dir === 1} onClick={() => props.onSort({ ...props.sort, dir: 1 })}>
                    Ascending
                </PaperContextMenuItem>
                <PaperContextMenuItem checked={props.sort.dir === -1} onClick={() => props.onSort({ ...props.sort, dir: -1 })}>
                    Descending
                </PaperContextMenuItem>
            </PaperContextMenu>
            {props.children}
        </PaperFlex>
    );
}
