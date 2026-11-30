import type { Component } from "solid-js";
import { PaperLayeredIcon } from "@mileniumhq/paperui";
import type { PanelItem } from "@mileniumhq/paperapi";
import { panelUrl } from "../../lib/shell";

/** A panel's icon at app-icon size: its manifest's picture, else the symbol it names, else a generic one. */
const PanelTile: Component<{ computerId: string; panel?: PanelItem }> = (props) => {
    const file = () => (props.panel?.icon?.includes(".") ? panelUrl(props.computerId, props.panel.id, props.panel.icon) : undefined);
    return <PaperLayeredIcon src={file()}>{props.panel?.icon || "dashboard"}</PaperLayeredIcon>;
};

export default PanelTile;
