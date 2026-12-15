// The tabs, along the top or down the side, and the buttons after them: new
// tab, its shells, split, saved commands, layout. A split's second shell is
// listed under its tab, to pick or close.
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { PaperButton, PaperFlex, PaperIcon, PaperList, PaperListItem, type LoaderStatus } from "@mileniumhq/paperui";
import type { MenuState } from "./Menus";
import { sessionTitle, shortTitle, shownFolder, tabTitle } from "./lib/tabs";
import styles from "./Terminal.module.css";
import type { PaperSymbol } from "@mileniumhq/paperapi";
import type { LiveSession, TerminalSession } from "./lib/contract";
import type { PlacedTab } from "./lib/placed";
import { t } from "./lang";

/** The computer a tab is on, as the tab shows it. */
export interface TabPlace {
    name: string;
    isThis: boolean;
    icon: PaperSymbol;
    /** another computer shows the same icon, so its name is said too */
    alike: boolean;
    /** the home folder of the shells there */
    home: string;
    connected: boolean;
}

export function TabBar(props: {
    tabs: PlacedTab[];
    live: Record<string, LiveSession>;
    place: (computer: string) => TabPlace;
    /** several computers: a tab says which one it is on */
    several: boolean;
    vertical: boolean;
    compact: boolean;
    mobile: boolean;
    /** the session picked: the focused shell of the tab in front */
    value: string;
    status: (tabId: string) => LoaderStatus | undefined;
    rang: (tabId: string) => boolean;
    onChoose: (session: string) => void;
    onReorder: (ids: string[]) => void;
    onCloseTab: (tabId: string) => void;
    onUnsplit: (tabId: string) => void;
    onMenu: (e: MouseEvent, tabId: string) => void;
}) {
    const folderOf = (tab: PlacedTab, session: TerminalSession) =>
        shownFolder(props.live[session.id]?.cwd || session.cwd || "", props.place(tab.computer).home);
    const hint = (tab: PlacedTab, session: TerminalSession, ...before: string[]) =>
        [...before, props.several ? props.place(tab.computer).name : "", folderOf(tab, session)].filter(Boolean).join("\n");
    let list: HTMLElement | undefined;
    const [fadeLeft, setFadeLeft] = createSignal(false);
    const [fadeRight, setFadeRight] = createSignal(false);
    const picked = createMemo(() => (props.tabs.some((tab) => tab.id === props.value || tab.split?.session.id === props.value) ? props.value : ""));
    const syncFade = () => {
        if (!list || props.vertical) {
            setFadeLeft(false);
            setFadeRight(false);
            return;
        }
        setFadeLeft(list.scrollLeft > 1);
        setFadeRight(list.scrollLeft + list.clientWidth < list.scrollWidth - 1);
    };
    const revealActive = () => {
        const value = picked();
        if (value) list?.querySelector(`[data-value="${CSS.escape(value)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
        syncFade();
    };
    // a tab shown without a click (a window opens on it, "+" made it, or the strip narrowed) may be past the edge
    createEffect(
        on([picked, () => props.vertical, () => props.compact, () => props.tabs.length], () => {
            queueMicrotask(revealActive);
        }),
    );
    onMount(() => {
        if (!list) return;
        const el = list;
        const onScroll = () => syncFade();
        const onWheel = (e: WheelEvent) => {
            if (props.vertical || el.scrollWidth <= el.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
            e.preventDefault();
            el.scrollLeft += e.deltaY;
            syncFade();
        };
        const observer = new ResizeObserver(revealActive);
        observer.observe(el);
        el.addEventListener("scroll", onScroll, { passive: true });
        el.addEventListener("wheel", onWheel, { passive: false });
        onCleanup(() => {
            observer.disconnect();
            el.removeEventListener("scroll", onScroll);
            el.removeEventListener("wheel", onWheel);
        });
    });
    return (
        <PaperList
            ref={(el: HTMLElement) => (list = el)}
            reorderable={!props.mobile}
            class={props.vertical ? undefined : styles.tabs}
            classList={{
                [styles.fadeLeft]: !props.vertical && fadeLeft() && !fadeRight(),
                [styles.fadeRight]: !props.vertical && fadeRight() && !fadeLeft(),
                [styles.fadeBoth]: !props.vertical && fadeLeft() && fadeRight(),
            }}
            compact={props.vertical || props.compact}
            direction={props.vertical ? "vertical" : "horizontal"}
            name="terminal-tabs"
            value={props.value}
            onValueChange={(val) => props.onChoose(String(val))}
            onReorder={(ids) => props.onReorder(ids.map(String))}
        >
            <For each={props.tabs}>
                {(tab) => {
                    const connected = createMemo(() => props.place(tab.computer).connected);
                    // another computer's tab wears its icon: there is no room for its name, unless the icon alone can't tell
                    const worn = createMemo(() => {
                        const { isThis, icon } = props.place(tab.computer);
                        return props.several && !isThis ? icon : "terminal";
                    });
                    const title = createMemo(() => {
                        const { isThis, alike, name } = props.place(tab.computer);
                        const said = tabTitle(tab, props.live);
                        return props.several && !isThis && alike ? t("tabs.onComputer", { computer: name, title: said }) : said;
                    });
                    const icon = () => {
                        if (props.rang(tab.id)) return "notifications_active";
                        return connected() ? worn() : "cloud_off";
                    };
                    return (
                    <>
                        <PaperListItem
                            icon={<PaperIcon symbol={icon()} />}
                            loaderStatus={props.status(tab.id)}
                            value={tab.id}
                            title={props.vertical ? hint(tab, tab) : hint(tab, tab, tabTitle(tab, props.live))}
                            onClosed={(closedId) => props.onCloseTab(String(closedId))}
                            onContextMenu={(e: MouseEvent) => props.onMenu(e, tab.id)}
                        >
                            {props.vertical ? title() : shortTitle(title())}
                        </PaperListItem>
                        <Show when={tab.split}>
                            {(shown) => {
                                // read once: a split keeps its session, and a read
                                // after the split closes would throw mid-update
                                const session = shown().session;
                                return (
                                    <PaperListItem
                                        icon="subdirectory_arrow_right"
                                        value={session.id}
                                        title={hint(tab, session)}
                                        aria-label={t("tabs.secondShell", { tab: tab.label })}
                                        onClosed={() => props.onUnsplit(tab.id)}
                                        onContextMenu={(e: MouseEvent) => props.onMenu(e, tab.id)}
                                    >
                                        {shortTitle(sessionTitle(session.id, props.live) || tab.label)}
                                    </PaperListItem>
                                );
                            }}
                        </Show>
                    </>
                    );
                }}
            </For>
        </PaperList>
    );
}

export function Toolbar(props: {
    vertical: boolean;
    compact: boolean;
    /** the panel is wide enough for the tabs down the side */
    sideRoom: boolean;
    /** the tab in front, if there is one, and whether it is split */
    shown: PlacedTab | undefined;
    /** its computer answers */
    connected: boolean;
    manyShells: boolean;
    /** several computers: a new tab can open on any of them */
    several: boolean;
    shellMenu: MenuState;
    splitMenu: MenuState;
    savedMenu: MenuState;
    onNewTab: () => void;
    onUnsplit: () => void;
    onToggleLayout: () => void;
}) {
    const split = () => Boolean(props.shown?.split);
    return (
        <PaperFlex direction="row" align="center" gap="half" paddingX="half" paddingY={props.vertical ? "half" : undefined}>
            <PaperButton size="tiny" icon onClick={() => props.onNewTab()} title={t("common.newTab")} aria-label={t("common.newTab")}>
                <PaperIcon>add</PaperIcon>
            </PaperButton>
            <Show when={props.manyShells || props.several}>
                <PaperButton
                    size="tiny"
                    icon
                    onClick={(e) => props.shellMenu.openBelow(e)}
                    title={props.several ? t("toolbar.newTabOnComputer") : t("toolbar.newTabWithShell")}
                    aria-label={props.several ? t("toolbar.newTabOnComputer") : t("toolbar.newTabWithShell")}
                    aria-haspopup="menu"
                    aria-expanded={props.shellMenu.isOpen()}
                >
                    <PaperIcon>expand_more</PaperIcon>
                </PaperButton>
            </Show>
            {/* a split is for a computer's screen; a phone can only close one made elsewhere */}
            <Show when={!props.compact || split()}>
                <PaperButton
                    size="tiny"
                    icon
                    onClick={(e) => (split() ? props.onUnsplit() : props.splitMenu.openBelow(e))}
                    title={split() ? t("common.closeSplit") : t("toolbar.split")}
                    aria-label={split() ? t("common.closeSplit") : t("toolbar.split")}
                    aria-haspopup={split() ? undefined : "menu"}
                    aria-expanded={split() ? undefined : props.splitMenu.isOpen()}
                    disabled={!props.shown || !props.connected}
                >
                    <PaperIcon>{split() ? "close_fullscreen" : "vertical_split"}</PaperIcon>
                </PaperButton>
            </Show>
            <PaperButton
                size="tiny"
                icon
                onClick={(e) => props.savedMenu.openBelow(e)}
                title={t("common.savedCommands")}
                aria-label={t("common.savedCommands")}
                aria-haspopup="menu"
                aria-expanded={props.savedMenu.isOpen()}
            >
                <PaperIcon>bookmarks</PaperIcon>
            </PaperButton>
            <Show when={props.sideRoom}>
                <PaperButton
                    size="tiny"
                    icon
                    onClick={() => props.onToggleLayout()}
                    title={props.vertical ? t("toolbar.tabsAlongTop") : t("toolbar.tabsDownSide")}
                    aria-label={props.vertical ? t("toolbar.tabsAlongTop") : t("toolbar.tabsDownSide")}
                >
                    <PaperIcon>{props.vertical ? "top_panel_open" : "side_navigation"}</PaperIcon>
                </PaperButton>
            </Show>
        </PaperFlex>
    );
}
