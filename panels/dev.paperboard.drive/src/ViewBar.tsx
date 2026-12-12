// The thin bar over a view's files: where you are, as a path whose parts go
// there (and take what's dropped on them), how the files show, and what the
// view puts after that.
import { createSignal, For, Index, Show, type ParentProps } from "solid-js";
import { createHostBars, PaperButton, PaperContextMenu, PaperContextMenuItem, PaperFlex, PaperIcon, PaperSeparator, PaperText, useContextMenuState, type PaperFileViewMode, type PaperFileViewSort, type PaperFileViewSortKey } from "@mileniumhq/paperui";
import styles from "./Browser.module.css";
import { t } from "./lang";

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

const KEYS: PaperFileViewSortKey[] = ["name", "modified", "size", "kind"];
const sortName = (key: PaperFileViewSortKey) => ({ name: t("viewBar.sortName"), modified: t("viewBar.sortModified"), size: t("viewBar.sortSize"), kind: t("viewBar.sortKind") })[key];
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
                aria-label={t("viewBar.up")}
                title={t("viewBar.up")}
                disabled={atTop()}
                onClick={() => !atTop() && props.onGo(props.crumbs[props.crumbs.length - 2].path)}
            >
                chevron_left
            </PaperButton>
            <nav class={styles.crumbs} aria-label={t("viewBar.path")}>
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
            <PaperFlex direction="row" align="center" gap="none" class={styles.modes} role="group" aria-label={t("viewBar.view")}>
                <PaperButton icon size="small" variant={props.mode === "icons" ? undefined : "text"} aria-pressed={props.mode === "icons"} aria-label={t("viewBar.icons")} title={t("viewBar.icons")} onClick={() => props.onMode("icons")}>
                    grid_view
                </PaperButton>
                <PaperButton icon size="small" variant={props.mode === "list" ? undefined : "text"} aria-pressed={props.mode === "list"} aria-label={t("viewBar.list")} title={t("viewBar.list")} onClick={() => props.onMode("list")}>
                    view_list
                </PaperButton>
            </PaperFlex>
            <PaperButton icon variant="text" size="small" aria-label={t("viewBar.sortBy")} title={t("viewBar.sortBy")} aria-haspopup="menu" onClick={(e) => menu.openBelow(e.currentTarget, { align: "right" })}>
                swap_vert
            </PaperButton>
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <For each={KEYS}>
                    {(key) => (
                        <PaperContextMenuItem checked={props.sort.key === key} onClick={() => props.onSort({ key, dir: props.sort.key === key ? props.sort.dir : firstDir(key) })}>
                            {key === "modified" && props.dateLabel ? props.dateLabel : sortName(key)}
                        </PaperContextMenuItem>
                    )}
                </For>
                <PaperSeparator />
                <PaperContextMenuItem checked={props.sort.dir === 1} onClick={() => props.onSort({ ...props.sort, dir: 1 })}>
                    {t("viewBar.ascending")}
                </PaperContextMenuItem>
                <PaperContextMenuItem checked={props.sort.dir === -1} onClick={() => props.onSort({ ...props.sort, dir: -1 })}>
                    {t("viewBar.descending")}
                </PaperContextMenuItem>
            </PaperContextMenu>
            {props.children}
        </PaperFlex>
    );
}
