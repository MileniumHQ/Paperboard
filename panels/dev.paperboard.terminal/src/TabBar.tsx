// The tabs, along the top or down the side, and the buttons after them: new
// tab, its shells, split, saved commands, layout. A split's second shell is
// listed under its tab, to pick or close.
import { createMemo, For, Show } from "solid-js";
import { computerIcon, PaperButton, PaperFlex, PaperIcon, PaperList, PaperListItem, type LoaderStatus } from "@mileniumhq/paperui";
import type { MenuState } from "./Menus";
import { sessionTitle, shortTitle, shownFolder, tabTitle } from "./lib/tabs";
import styles from "./Terminal.module.css";
import type { LiveSession, TerminalSession } from "./lib/contract";
import type { PlacedTab } from "./lib/placed";

/** The computer a tab is on, as the tab shows it. */
export interface TabPlace {
    name: string;
    isThis: boolean;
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
    return (
        <PaperList
            reorderable
            class={props.vertical ? undefined : styles.tabs}
            compact={props.vertical}
            direction={props.vertical ? "vertical" : "horizontal"}
            name="terminal-tabs"
            value={props.value}
            onValueChange={(val) => props.onChoose(String(val))}
            onReorder={(ids) => props.onReorder(ids.map(String))}
        >
            <For each={props.tabs}>
                {(tab) => {
                    const connected = createMemo(() => props.place(tab.computer).connected);
                    const name = createMemo(() => props.place(tab.computer).name);
                    const isThis = createMemo(() => props.place(tab.computer).isThis);
                    const icon = () => {
                        if (props.rang(tab.id)) return "notifications_active";
                        if (!connected()) return "cloud_off";
                        // another computer's tab wears its icon: there is no room for its name
                        return props.several && !isThis() ? computerIcon({ name: name(), isThis: false }) : "terminal";
                    };
                    return (
                    <>
                        <PaperListItem
                            icon={icon()}
                            loaderStatus={props.status(tab.id)}
                            value={tab.id}
                            title={props.vertical ? hint(tab, tab) : hint(tab, tab, tabTitle(tab, props.live))}
                            onClosed={(closedId) => props.onCloseTab(String(closedId))}
                            onContextMenu={(e: MouseEvent) => props.onMenu(e, tab.id)}
                        >
                            {props.vertical ? tabTitle(tab, props.live) : shortTitle(tabTitle(tab, props.live))}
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
                                        aria-label={`${tab.label}, second shell`}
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
            <PaperButton size="tiny" icon onClick={() => props.onNewTab()} title="New Tab" aria-label="New Tab">
                <PaperIcon>add</PaperIcon>
            </PaperButton>
            <Show when={props.manyShells || props.several}>
                <PaperButton
                    size="tiny"
                    icon
                    onClick={(e) => props.shellMenu.openBelow(e)}
                    title={props.several ? "New tab on another computer" : "New tab with another shell"}
                    aria-label={props.several ? "New tab on another computer" : "New tab with another shell"}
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
                    title={split() ? "Close Split" : "Split"}
                    aria-label={split() ? "Close Split" : "Split"}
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
                title="Saved commands"
                aria-label="Saved commands"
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
                    title={props.vertical ? "Tabs along the top" : "Tabs down the side"}
                    aria-label={props.vertical ? "Tabs along the top" : "Tabs down the side"}
                >
                    <PaperIcon>{props.vertical ? "top_panel_open" : "side_navigation"}</PaperIcon>
                </PaperButton>
            </Show>
        </PaperFlex>
    );
}
