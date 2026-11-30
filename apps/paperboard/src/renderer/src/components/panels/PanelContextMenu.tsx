import { Index, Show, type Component } from "solid-js";
import { PaperContextMenu, PaperContextMenuItem, PaperContextMenuSub, useContextMenuState } from "@mileniumhq/paperui";
import type { PanelPlace } from "./panelDialogs";

interface PanelContextMenuProps {
    menu: ReturnType<typeof useContextMenuState>;
    /** the computers that have the panel, the one its tile stands for first */
    places: readonly PanelPlace[];
    onClose: () => void;
    onRestart: () => void;
    onToggle: (place: PanelPlace) => void;
    onRemove: () => void;
}

// A panel's right-click menu. With several computers, each says whether the
// panel is disabled there.
const PanelContextMenu: Component<PanelContextMenuProps> = (props) => (
    <PaperContextMenu open={props.menu.isOpen()} target={props.menu.target()} placement={props.menu.placement()} onClose={() => props.onClose()}>
        <PaperContextMenuItem icon="refresh" disabled={!props.places[0]?.connected || props.places[0].disabled} onClick={() => props.onRestart()}>
            Restart Panel
        </PaperContextMenuItem>
        <Show
            when={props.places.length > 1}
            fallback={
                <PaperContextMenuItem icon={props.places[0]?.disabled ? "power" : "power_off"} disabled={!props.places[0]?.connected} onClick={() => props.onToggle(props.places[0]!)}>
                    {props.places[0]?.disabled ? "Enable Panel" : "Disable Panel"}
                </PaperContextMenuItem>
            }
        >
            <PaperContextMenuSub icon="power_off" label="Disable On">
                <Index each={props.places}>
                    {(place) => (
                        <PaperContextMenuItem icon={place().icon} checked={place().disabled} disabled={!place().connected} onClick={() => props.onToggle(place())}>
                            {place().name}
                        </PaperContextMenuItem>
                    )}
                </Index>
            </PaperContextMenuSub>
        </Show>
        <PaperContextMenuItem icon="delete" danger onClick={() => props.onRemove()}>
            Remove Panel
        </PaperContextMenuItem>
    </PaperContextMenu>
);

export default PanelContextMenu;
