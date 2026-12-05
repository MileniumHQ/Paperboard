import { getTransport, RPC_ROUTES } from "./ipc";
import { panelInstallParams } from "./transport/params";
import { fetchRegistryIndex, registryUrl } from "./config";
import { mergeRegistryWithInstalled, type PanelItem, type RegistryPanelRecord } from "./panelMerge";

import { newClientId, PANELS_EVENT } from "./channels";
import { whenChanged } from "./transport/whenChanged";
import type { RpcEventPayloads } from "./protocol/events";

export type { PanelItem };

/** what an uninstall that worked left behind */
export interface UninstallResult {
    /** the packages only this panel used that could not be removed, each with why */
    packagesWarning?: string;
}

/** how far an install is: `percent` is of the download while `stage` is "downloading" */
export type PanelInstallProgress = Pick<RpcEventPayloads["progress"], "stage" | "percent" | "bytesLoaded" | "bytesTotal">;

/** an installed panel that isn't listed, because its manifest is unreadable or invalid */
export interface InvalidPanel {
    /** the panel's folder name */
    id: string;
    /** what is wrong with its manifest */
    error: string;
}

export interface InstalledPanels {
    panels: PanelItem[];
    /** those whose manifest is broken */
    invalid: InvalidPanel[];
    /** those Paperboard has and this computer couldn't get (it tries again), with why */
    missing: InvalidPanel[];
}

// panel store and lifecycle; an omitted scope is the computer initPaperApi
// bound, else the one this context was granted (identity.ts)
export const panelsApi = {
    list: (scope?: string): Promise<PanelItem[]> =>
        RPC_ROUTES["panels-list"].call(scope, {}),
    /** every installed panel: the ones that load, and the ones whose manifest is broken, with why */
    listInstalled: (scope?: string): Promise<InstalledPanels> =>
        RPC_ROUTES["panels-list-installed"].call(scope, {}),
    /** Hears that the computer's panels, or how they are, may have changed, and that its connection came back, when they may have. */
    onChanged: (listener: () => void, scope?: string): (() => void) => whenChanged(PANELS_EVENT, listener, scope),

    /** every panel the registry of the computer at `scope` publishes, by id; rejects when the registry can't be read */
    published: (scope?: string): Promise<Record<string, RegistryPanelRecord>> => fetchRegistryIndex(undefined, undefined, scope),

    /** merges registry index with installed panels */
    registry: async (scope?: string): Promise<PanelItem[]> => {
        // a failure here reaches the caller, which shows recovery rather
        // than an empty installed set that turns Open buttons into Download
        const installed = await panelsApi.list(scope);

        try {
            const registry = await registryUrl(scope);
            const registryData = await fetchRegistryIndex(undefined, undefined, scope);
            // An installed panel describes itself: its own manifest is
            // what runs on this computer. The registry record only adds
            // what the install lacks and the newest release it offers.
            return mergeRegistryWithInstalled(registryData, installed, registry);
        } catch (err) {
            // Preserve the error so the shell can retain prior data and
            // display its retry action.
            console.error("[panels] registry unavailable:", err);
            throw err;
        }
    },

    /** resolves with the installed panel's manifest */
    install: async (panelId: string, scope?: string, options?: { onProgress?: (progress: PanelInstallProgress) => void }): Promise<PanelItem> => {
        const onProgress = options?.onProgress;
        if (!onProgress) return RPC_ROUTES["panel-install"].call(scope, await panelInstallParams(panelId, undefined, scope));
        const downloadId = newClientId(panelId);
        const off = getTransport(scope).subscribeEvent("progress", (progress) => {
            if (progress.downloadId === downloadId) onProgress(progress);
        });
        try {
            return await RPC_ROUTES["panel-install"].call(scope, await panelInstallParams(panelId, downloadId, scope));
        } finally {
            off();
        }
    },
    /**
     * Removes the panel's code. Config, files and saved credentials are
     * kept unless `deleteData` is explicitly true. Rejects when the panel
     * couldn't be uninstalled; resolves with `packagesWarning` when it is
     * gone but packages only it used could not be removed, which the person
     * who asked must be shown.
     */
    uninstall: (
        panelId: string,
        scope?: string,
        options?: { deleteData?: boolean },
    ): Promise<UninstallResult> =>
        RPC_ROUTES["panel-uninstall"].call(scope, { panelId, deleteData: options?.deleteData === true }),
    /**
     * Runs the panel on the computer, or doesn't: its service and what it
     * runs stop, and its code and data stay. Disabling one that runs
     * something does nothing and answers with those processes as `held`,
     * unless `stop` is true.
     */
    setEnabled: (panelId: string, enabled: boolean, scope?: string, options?: { stop?: boolean }): Promise<{ held?: string[] }> =>
        RPC_ROUTES["panel-set-enabled"].call(scope, { panelId, enabled, stop: options?.stop === true }),
    /** Restarts the panel's service; false when it declares none. */
    restartService: (panelId: string, scope?: string): Promise<boolean> =>
        RPC_ROUTES["panel-restart-service"].call(scope, { panelId }),
};

export const panels = panelsApi;
