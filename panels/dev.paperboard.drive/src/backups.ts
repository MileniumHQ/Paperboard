// What every panel has backed up, anywhere that can be reached: asked of the
// first computer that answers, since every paired one has the same locations.
import { createEffect, createMemo, on, onCleanup } from "solid-js";
import { onComputer, panelAssetUrl, panelsApi, type BackupLocation } from "@mileniumhq/paperapi";
import { createRead } from "@mileniumhq/paperui";
import { backupsAt, panelBackups, type PanelBackups } from "./lib/backupFiles";
import type { Places } from "./places";

/** what a drag from a panel's backups says it comes from, and what the sidebar calls their view */
const BACKUPS = "backups/";
/** the section's own entry, while nothing in it can be read */
export const UNREAD_BACKUPS = BACKUPS;
export const backupsKey = (panelId: string) => `${BACKUPS}${panelId}`;
/** Which panel's backups a view's key names; null for a place's. */
export const backupsPanel = (key: string): string | null => (key.startsWith(BACKUPS) ? key.slice(BACKUPS.length) : null);

export interface BackedUpPanel extends PanelBackups {
    key: string;
    name: string;
    icon: string | undefined;
}

/** Why a location couldn't be read, for people. */
function whyUnread(location: BackupLocation, error: string, reachable: readonly string[]): string {
    if (location.kind !== "computer") return `${location.label}: ${error}`;
    return reachable.includes(location.id) ? error : `${location.label} isn't connected.`;
}

export type Backups = ReturnType<typeof createBackups>;

export function createBackups(places: Places) {
    const asked = createMemo(() => places.reachable()[0] ?? null);
    const read = createRead(
        // which computers can be reached is which backups can be
        async (reachable: string) => {
            const computer = reachable.split("\n")[0]!;
            const [locations, installed] = await Promise.all([onComputer(computer).backups.everywhere(null), panelsApi.list()]);
            const nameOf = (id: string) => installed.find((panel) => panel.id === id)?.name ?? id;
            return {
                computer,
                panels: panelBackups(locations, nameOf).map((panel): BackedUpPanel => {
                    const icon = installed.find(({ id }) => id === panel.panelId)?.icon;
                    return { ...panel, key: backupsKey(panel.panelId), name: nameOf(panel.panelId), icon: icon && panelAssetUrl(panel.panelId, icon) };
                }),
                /** the locations that couldn't be read, and why */
                unread: locations.flatMap(({ location, error }) => (error === null ? [] : [{ key: location.id, why: whyUnread(location, error, reachable.split("\n")) }])),
                anyRead: locations.some(({ error }) => error === null),
            };
        },
        { source: () => places.reachable().join("\n") || null, key: "key" },
    );
    createEffect(
        on(asked, (computer) => {
            if (computer) onCleanup(onComputer(computer).backups.onChanged(null, () => void read.reload()));
        }),
    );
    const panels = createMemo(() => read.value()?.panels ?? []);
    /** why none of them can be read; null when some were, or it isn't known yet */
    const failure = createMemo((): string | null => {
        if (read.error()) return read.error();
        const value = read.value();
        if (value && !value.anyRead) return value.unread.map(({ why }) => why).join("\n");
        return null;
    });
    return {
        panels,
        failure,
        unread: () => read.value()?.unread ?? [],
        loading: read.loading,
        reload: read.reload,
        find: (panelId: string) => panels().find((panel) => panel.panelId === panelId),
        /** the computer that was asked: what a location's id means is its */
        asked: () => read.value()?.computer ?? null,
        at: (panelId: string, paths: readonly string[]) => {
            const panel = panels().find((p) => p.panelId === panelId);
            return panel ? backupsAt(panel, paths) : [];
        },
    };
}
