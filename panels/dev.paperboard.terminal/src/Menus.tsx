// The panel's menus: a tab's, a screen's, Split's and New Tab's shells.
import { createMemo, For, Show, type JSX } from "solid-js";
import { computerIcon, PaperContextMenu, PaperContextMenuHeader, PaperContextMenuItem, type useContextMenuState } from "@mileniumhq/paperui";
import type { ComputerStatus, TerminalShell } from "@mileniumhq/paperapi";
import { shortcutLabel } from "./keys";
import type { SplitDirection } from "./lib/contract";

export type MenuState = ReturnType<typeof useContextMenuState>;

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

export function Menu(props: { state: MenuState; onClose?: () => void; children: JSX.Element }) {
    return (
        <PaperContextMenu
            open={props.state.isOpen()}
            target={props.state.target()}
            placement={props.state.placement()}
            onClose={() => (props.onClose ? props.onClose() : props.state.close())}
        >
            {props.children}
        </PaperContextMenu>
    );
}

/** Split Right and Split Down, or Close Split once it is split; a phone can only close one made elsewhere */
function SplitItems(props: { split: boolean; compact: boolean; connected: boolean; onSplit: (direction: SplitDirection) => void; onUnsplit?: () => void }) {
    return (
        <Show
            when={props.split}
            fallback={
                <Show when={!props.compact}>
                    <PaperContextMenuItem icon="splitscreen_right" disabled={!props.connected} onClick={() => props.onSplit("right")}>
                        Split Right
                    </PaperContextMenuItem>
                    <PaperContextMenuItem icon="splitscreen_bottom" disabled={!props.connected} onClick={() => props.onSplit("down")}>
                        Split Down
                    </PaperContextMenuItem>
                </Show>
            }
        >
            <PaperContextMenuItem icon="close_fullscreen" disabled={!props.connected} onClick={() => props.onUnsplit?.()}>
                Close Split
            </PaperContextMenuItem>
        </Show>
    );
}

export function TabMenu(props: {
    state: MenuState;
    split: boolean;
    compact: boolean;
    /** its computer answers; nothing can be asked of a tab until it does */
    connected: boolean;
    onClose: () => void;
    onRename: () => void;
    onSplit: (direction: SplitDirection) => void;
    onUnsplit: () => void;
    onCloseTab: () => void;
}) {
    // each item acts on the tab the menu was opened on; the menu closes after it
    return (
        <Menu state={props.state} onClose={props.onClose}>
            <PaperContextMenuItem icon="edit" disabled={!props.connected} onClick={() => props.onRename()}>
                Rename Tab
            </PaperContextMenuItem>
            <SplitItems split={props.split} compact={props.compact} connected={props.connected} onSplit={props.onSplit} onUnsplit={props.onUnsplit} />
            <PaperContextMenuItem icon="close" danger disabled={!props.connected} onClick={() => props.onCloseTab()}>
                Close Tab
            </PaperContextMenuItem>
        </Menu>
    );
}

export function ScreenMenu(props: {
    state: MenuState;
    split: boolean;
    compact: boolean;
    /** the shell's computer answers */
    connected: boolean;
    onCopy: () => void;
    onPaste: () => void;
    onCopyLastOutput: () => void;
    onFind: () => void;
    onJump: (direction: -1 | 1) => void;
    onSplit: (direction: SplitDirection) => void;
    onUnsplit: () => void;
}) {
    const keybind = (action: Parameters<typeof shortcutLabel>[0]) => (props.compact ? undefined : shortcutLabel(action, MAC));
    return (
        <Menu state={props.state}>
            <PaperContextMenuItem icon="content_copy" keybind={keybind("copy")} onClick={() => props.onCopy()}>
                Copy
            </PaperContextMenuItem>
            <PaperContextMenuItem icon="content_paste" disabled={!props.connected} onClick={() => props.onPaste()}>
                Paste
            </PaperContextMenuItem>
            <PaperContextMenuItem icon="output" onClick={() => props.onCopyLastOutput()}>
                Copy Last Output
            </PaperContextMenuItem>
            <PaperContextMenuItem icon="search" keybind={keybind("find")} onClick={() => props.onFind()}>
                Find…
            </PaperContextMenuItem>
            <PaperContextMenuItem icon="keyboard_arrow_up" keybind={keybind("previous-prompt")} onClick={() => props.onJump(-1)}>
                Previous Prompt
            </PaperContextMenuItem>
            <PaperContextMenuItem icon="keyboard_arrow_down" keybind={keybind("next-prompt")} onClick={() => props.onJump(1)}>
                Next Prompt
            </PaperContextMenuItem>
            <SplitItems split={props.split} compact={props.compact} connected={props.connected} onSplit={props.onSplit} onUnsplit={props.onUnsplit} />
        </Menu>
    );
}

export function SplitMenu(props: { state: MenuState; onSplit: (direction: SplitDirection) => void }) {
    return (
        <Menu state={props.state}>
            <SplitItems split={false} compact={false} connected onSplit={props.onSplit} />
        </Menu>
    );
}

/** A computer a new tab can open on. */
export interface ShellPlace {
    id: string;
    name: string;
    isThis: boolean;
    /** the shells it has, its default first; none known when it couldn't be asked */
    shells: readonly TerminalShell[];
    status: ComputerStatus;
}

const WHY_NOT: Record<Exclude<ComputerStatus, "connected">, string> = {
    connecting: "Connecting…",
    off: "Off",
    outdated: "Needs an update",
    missing: "No Terminal",
};

/** New Tab's choices: the computers when there are several, then the shells of the one in front. */
export function ShellMenu(props: {
    state: MenuState;
    places: readonly ShellPlace[];
    /** the computer in front, whose shells are listed */
    current: string;
    onPick: (computer: string, shell?: string) => void;
}) {
    const note = ({ status, shells }: ShellPlace) => (status === "connected" ? shells[0]?.name : WHY_NOT[status]);
    const several = () => props.places.length > 1;
    // by id, so a computer that changes keeps its row
    const ids = createMemo(() => props.places.map((place) => place.id), undefined, { equals: (a, b) => a.join("\n") === b.join("\n") });
    const front = () => props.places.find((place) => place.id === props.current);
    // a computer's own row opens its default shell
    const shells = () => (several() ? front()?.shells.slice(1) : front()?.shells) ?? [];
    return (
        <Menu state={props.state}>
            <Show when={several()}>
                <PaperContextMenuHeader>New tab on</PaperContextMenuHeader>
                <For each={ids()}>
                    {(id) => {
                        const place = createMemo<ShellPlace>((last) => props.places.find((one) => one.id === id) ?? last!);
                        const name = createMemo(() => place().name);
                        const isThis = createMemo(() => place().isThis);
                        return (
                            <PaperContextMenuItem
                                value={id}
                                icon={computerIcon({ name: name(), isThis: isThis() })}
                                keybind={note(place())}
                                disabled={place().status !== "connected"}
                                onClick={() => props.onPick(id)}
                            >
                                {name()}
                            </PaperContextMenuItem>
                        );
                    }}
                </For>
            </Show>
            <Show when={front()?.status === "connected" && shells().length > 0}>
                <PaperContextMenuHeader>{several() ? `On ${front()?.name} with` : "New tab with"}</PaperContextMenuHeader>
                <For each={shells()}>
                    {(shell, index) => (
                        <PaperContextMenuItem
                            value={shell.path}
                            icon="terminal"
                            description={shell.path}
                            keybind={!several() && index() === 0 ? "Default" : undefined}
                            onClick={() => props.onPick(props.current, shell.path)}
                        >
                            {shell.name}
                        </PaperContextMenuItem>
                    )}
                </For>
            </Show>
        </Menu>
    );
}
