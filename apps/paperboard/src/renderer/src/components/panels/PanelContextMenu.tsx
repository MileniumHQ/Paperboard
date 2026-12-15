import { Index, Show, type Component } from "solid-js";
import { PaperIcon, PaperContextMenu, PaperContextMenuItem, PaperContextMenuSub, useContextMenuState } from "@mileniumhq/paperui";
import type { PanelPlace } from "./panelDialogs";
import { t } from "../../../../shared/lang";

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
            {t("panels.restart")}
        </PaperContextMenuItem>
        <Show
            when={props.places.length > 1}
            fallback={
                <PaperContextMenuItem icon={props.places[0]?.disabled ? "power" : "power_off"} disabled={!props.places[0]?.connected} onClick={() => props.onToggle(props.places[0]!)}>
                    {props.places[0]?.disabled ? t("panels.enablePanel") : t("panels.disablePanel")}
                </PaperContextMenuItem>
            }
        >
            <PaperContextMenuSub icon="power_off" label={t("panels.disableOn")}>
                <Index each={props.places}>
                    {(place) => (
                        <PaperContextMenuItem icon={<PaperIcon symbol={place().icon} />} checked={place().disabled} disabled={!place().connected} onClick={() => props.onToggle(place())}>
                            {place().name}
                        </PaperContextMenuItem>
                    )}
                </Index>
            </PaperContextMenuSub>
        </Show>
        <PaperContextMenuItem icon="delete" danger onClick={() => props.onRemove()}>
            {t("panels.remove")}
        </PaperContextMenuItem>
    </PaperContextMenu>
);

export default PanelContextMenu;
