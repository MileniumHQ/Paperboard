import type { PanelItem } from "@mileniumhq/paperapi";
import type { ComputerInfo } from "../../lib/shell";
import type { HomeItem } from "../../lib/homeLayout";
import type { TileStatus } from "./WidgetTile";
import { sizeLabel } from "./WidgetLibrary";
import { builtinWidget } from "./builtins";
import { t } from "../../../../shared/lang";

export interface TileFacts {
    computers: ComputerInfo[];
    panelsByComputer: Record<string, PanelItem[]>;
    panelsLoadFailed: Record<string, boolean>;
    /** lists a computer's panels again */
    refreshPanels: (computerId: string) => void;
}

/** what a placed widget can show: itself, or why it isn't there (with a retry when one can help) */
export function tileStatus(item: HomeItem, facts: TileFacts): TileStatus {
    const comp = facts.computers.find((c) => c.id === item.computerId);
    if (!comp) return { kind: "unavailable", message: t("widgetTile.computerRemoved") };
    if (item.source === "builtin") {
        const builtin = builtinWidget(item.widgetId);
        if (!builtin) return { kind: "unavailable", message: t("widgetTile.noSuchWidget") };
        if (!builtin.declaration.sizes.includes(item.size)) {
            return { kind: "unavailable", message: t("widgetTile.noSuchSize", { name: builtin.declaration.name, size: sizeLabel(item.size) }) };
        }
        const offered = (builtin.declaration.options ?? []).every((option) =>
            builtin.choices?.[option.id]?.some((choice) => choice.value === item.options?.[option.id]),
        );
        if (!offered) return { kind: "unavailable", message: t("widgetTile.noSuchChoice", { name: builtin.declaration.name.toLowerCase() }) };
        if (builtin.perComputer && !comp.isLocal && comp.status?.connected === false) {
            return { kind: "unavailable", message: t("widgetTile.offline", { name: comp.name }) };
        }
        return { kind: "ok" };
    }
    const retry = () => facts.refreshPanels(item.computerId);
    if (!comp.isLocal && comp.status?.connected === false) {
        return { kind: "unavailable", message: t("widgetTile.offline", { name: comp.name }), retry };
    }
    const panels = facts.panelsByComputer[item.computerId];
    if (!panels) {
        if (facts.panelsLoadFailed[item.computerId]) {
            return { kind: "unavailable", message: t("widgetTile.panelsFailed", { name: comp.name }), retry };
        }
        return { kind: "waiting", message: t("widgetTile.loadingWidget") };
    }
    const panel = panels.find((p) => p.id === item.panelId);
    if (!panel) return { kind: "unavailable", message: t("widgetTile.notInstalled", { panel: item.panelId, name: comp.name }), retry };
    const widget = panel.widgets?.find((w) => w.id === item.widgetId);
    if (!widget) return { kind: "unavailable", message: t("widgetTile.noLongerOffered", { panel: panel.name }), retry };
    if (!widget.sizes.includes(item.size)) {
        return { kind: "unavailable", message: t("widgetTile.noLongerOfferedSize", { panel: panel.name, size: sizeLabel(item.size) }) };
    }
    return { kind: "ok" };
}
