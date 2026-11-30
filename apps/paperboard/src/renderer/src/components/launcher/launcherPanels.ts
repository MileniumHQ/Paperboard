import type { PanelItem } from "@mileniumhq/paperapi";

/** What the launcher needs of a computer. */
export interface LauncherComputer {
    id: string;
    isLocal?: boolean;
    status: { connected: boolean };
}

/** A panel as the launcher shows it: once, however many computers have it. */
export interface LauncherPanel {
    id: string;
    name: string;
    /** the computer whose copy draws the icon and opens */
    computerId: string;
    panel: PanelItem;
    /** "disabled" on that computer, or "off": the computer can't be reached */
    state: "ready" | "disabled" | "off";
}

const reached = (computer: LauncherComputer) => computer.isLocal === true || computer.status.connected;

/**
 * Every installed panel once, by name. This computer's copy stands for it;
 * where it has none, the first that can be opened does.
 */
export function launcherPanels(computers: readonly LauncherComputer[], panelsByComputer: Record<string, PanelItem[]>): LauncherPanel[] {
    const standing = (computer: LauncherComputer, panel: PanelItem) =>
        computer.isLocal ? 0 : !reached(computer) ? 3 : panel.disabled ? 2 : 1;
    const byId = new Map<string, LauncherPanel & { rank: number }>();
    for (const computer of computers) {
        for (const panel of panelsByComputer[computer.id] ?? []) {
            const rank = standing(computer, panel);
            const other = byId.get(panel.id);
            if (other && other.rank <= rank) continue;
            byId.set(panel.id, {
                id: panel.id,
                name: panel.name,
                computerId: computer.id,
                panel,
                state: !reached(computer) ? "off" : panel.disabled ? "disabled" : "ready",
                rank,
            });
        }
    }
    return [...byId.values()]
        .map(({ rank: _rank, ...panel }) => panel)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
