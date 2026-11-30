import type { PanelItem } from "@mileniumhq/paperapi";

/** A panel as the launcher shows it: once, however many computers have it. */
export interface LauncherPanel {
    id: string;
    name: string;
    /** the computer whose copy draws the icon and opens */
    computerId: string;
    panel: PanelItem;
}

/**
 * Every installed panel once, by name. The first computer in the list that
 * has it stands for it.
 */
export function launcherPanels(computerIds: readonly string[], panelsByComputer: Record<string, PanelItem[]>): LauncherPanel[] {
    const byId = new Map<string, LauncherPanel>();
    for (const computerId of computerIds) {
        for (const panel of panelsByComputer[computerId] ?? []) {
            if (!byId.has(panel.id)) byId.set(panel.id, { id: panel.id, name: panel.name, computerId, panel });
        }
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
