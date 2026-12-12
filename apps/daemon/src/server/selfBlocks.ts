// Paperboard's own blocks (dev.paperboard.self), answered by the daemon on
// every computer: what the computer is and how busy, the paired computers,
// the panels' problems, and the panels themselves, added, updated, enabled,
// restarted and removed as the shell does it. Another computer's are its
// daemon's own, reached through the Blocks panel's computer picker.
import { CORE_BLOCKS_PANEL } from "@mileniumhq/paperapi/blocksSchema";
import { hostedBlocks, type BlockSet, type BlocksHandle, type BlocksHost } from "@mileniumhq/paperapi/blocks";
import { fetchRegistryJson } from "@mileniumhq/paperapi/registryFetch";
import type { PanelManifest } from "@mileniumhq/paperapi/protocol";
import { logger } from "../core/logger";
import type { PaperCraneEngine } from "../engine/index";
import { newerPanelRelease, type PanelRelease } from "../packages/panelRelease";
import { installPanelHere, uninstallPanelHere, updatePanelHere } from "../panels/panelOps";
import type { PanelKeeper } from "../peers/panelKeeper";
import type { Peers } from "../peers/peers";
import { problemsFor } from "../rpc/problems";
import { usageRoots } from "../rpc/system";
import { PAPERCRANE_VERSION } from "../system/discovery";
import { getDetailedOsInfo } from "../system/osInfo";
import { usageSampler } from "../system/usage";
import { t } from "../lang";

// the store changes a few times a day; a flow asking every minute reads it once
const STORE_KEPT_MS = 5 * 60_000;

export interface SelfBlocksParts {
    engine: PaperCraneEngine;
    peers: Peers;
    keeper: PanelKeeper;
}

interface StorePanel {
    name: string;
    version: string;
    description: string;
}

/** The newest release of each panel in the store, read once in a while. */
function storeReader(engine: PaperCraneEngine) {
    let kept: { at: number; url: string; panels: Promise<Map<string, StorePanel>> } | null = null;
    const read = async (url: string) => {
        const index = await fetchRegistryJson(`${url}/panels/index.json`);
        const panels = new Map<string, StorePanel>();
        for (const [id, record] of Object.entries(index)) {
            if (!record || typeof record !== "object") continue;
            const version = record.version ?? record.manifest?.version;
            if (typeof version !== "string" || !version) continue;
            panels.set(id, {
                name: typeof record.name === "string" && record.name ? record.name : id,
                version,
                description: typeof record.description === "string" ? record.description : (record.manifest?.description ?? ""),
            });
        }
        return panels;
    };
    const store = (): Promise<Map<string, StorePanel>> => {
        const url = engine.releaseSource().url;
        if (!kept || kept.url !== url || Date.now() - kept.at > STORE_KEPT_MS) {
            const panels = read(url);
            kept = { at: Date.now(), url, panels };
            // quiet: the block that asked fails with why; a store that couldn't be read is asked again next time
            panels.catch(() => {
                if (kept?.panels === panels) kept = null;
            });
        }
        return kept.panels;
    };
    return store;
}

/** What each installed panel can update to, asked of the registry once in a while. */
function releaseReader(engine: PaperCraneEngine) {
    const kept = new Map<string, { at: number; release: Promise<PanelRelease | null> }>();
    return (id: string, version: string): Promise<PanelRelease | null> => {
        const now = Date.now();
        for (const [key, { at }] of kept) if (now - at > STORE_KEPT_MS) kept.delete(key);
        const url = engine.releaseSource().url;
        // an update, or another registry, asks again
        const key = `${url} ${id}@${version}`;
        const found = kept.get(key);
        if (found) return found.release;
        const release = newerPanelRelease(url, id, version);
        kept.set(key, { at: now, release });
        // quiet: the block that asked fails with why; a record that couldn't be read is asked again next time
        release.catch(() => {
            if (kept.get(key)?.release === release) kept.delete(key);
        });
        return release;
    };
}

export function selfBlocks(parts: SelfBlocksParts): BlockSet {
    const { engine, peers } = parts;
    const SYSTEM = t("blocks.categories.system");
    const PANELS = t("blocks.categories.panels");
    const store = storeReader(engine);
    const newer = releaseReader(engine);

    const installed = async (): Promise<PanelManifest[]> => (await engine.listPanels()).panels;
    const panelOf = async (id: string): Promise<PanelManifest> => {
        const panel = (await installed()).find((one) => one.id === id);
        if (!panel) throw new Error(t("blocks.errors.notInstalled", { panel: id }));
        return panel;
    };
    /** the registry's newer release of an installed panel, waiting or not; a linked one runs from its source folder, so nothing installs over it */
    const releaseOf = (panel: PanelManifest): Promise<PanelRelease | null> =>
        panel.isLinked || panel.isDevLink || !panel.version ? Promise.resolve(null) : newer(panel.id, panel.version);
    /** the version it can update to now, as the updater would */
    const updateOf = async (panel: PanelManifest): Promise<string | null> => {
        const release = await releaseOf(panel);
        return release && !release.waits ? release.version : null;
    };
    const storePanelOf = async (id: string): Promise<StorePanel> => {
        const panel = (await store()).get(id);
        if (!panel) throw new Error(t("blocks.errors.notInStore", { panel: id }));
        return panel;
    };
    const computerOf = (id: string) => {
        const computer = peers.computers().find((one) => one.id === id);
        if (!computer) throw new Error(t("blocks.errors.notPaired"));
        return computer;
    };

    return {
        categories: [
            { name: SYSTEM, icon: "computer" },
            { name: PANELS, icon: "widgets" },
        ],
        types: [
            {
                id: "computer",
                name: t("blocks.computer.name"),
                icon: "computer",
                category: SYSTEM,
                description: t("blocks.computer.description"),
                base: "text",
                choices: () => peers.computers().map(({ id, name }) => ({ label: name, value: id })),
                fields: {
                    name: { type: "text", name: t("blocks.computer.fieldName"), resolve: (id: string) => computerOf(id).name },
                    online: {
                        type: "boolean",
                        name: t("blocks.computer.fieldOnline"),
                        description: t("blocks.computer.fieldOnlineDescription"),
                        resolve: (id: string) => computerOf(id).isThis || !peers.isDown(id),
                    },
                    this: { type: "boolean", name: t("blocks.computer.fieldThis"), resolve: (id: string) => computerOf(id).isThis },
                },
            },
            {
                id: "usage",
                name: t("blocks.usage.name"),
                icon: "monitoring",
                category: SYSTEM,
                description: t("blocks.usage.description"),
                base: "object",
                fields: {
                    cpu: { type: "number", name: t("blocks.usage.cpu"), description: t("blocks.usage.cpuDescription"), optional: true },
                    "memory-used": { type: "number", name: t("blocks.usage.memoryUsed") },
                    "memory-total": { type: "number", name: t("blocks.usage.memoryTotal") },
                    "disk-used": { type: "number", name: t("blocks.usage.diskUsed"), description: t("blocks.usage.diskUsedDescription"), optional: true },
                    "disk-total": { type: "number", name: t("blocks.usage.diskTotal"), description: t("blocks.usage.diskTotalDescription"), optional: true },
                    uptime: { type: "duration", name: t("blocks.usage.uptime"), description: t("blocks.usage.uptimeDescription") },
                },
            },
            {
                id: "problem",
                name: t("blocks.problem.name"),
                icon: "error",
                category: SYSTEM,
                description: t("blocks.problem.description"),
                base: "object",
                fields: {
                    panel: { type: "panel", name: t("blocks.problem.panel") },
                    title: { type: "text", name: t("blocks.problem.title"), description: t("blocks.problem.titleDescription") },
                    message: { type: "text", name: t("blocks.problem.message"), description: t("blocks.problem.messageDescription") },
                    at: { type: "timestamp", name: t("blocks.problem.reportedAt") },
                },
            },
            {
                id: "panel",
                name: t("blocks.panel.name"),
                icon: "widgets",
                category: PANELS,
                description: t("blocks.panel.description"),
                base: "text",
                choices: async () =>
                    (await installed()).sort((a, b) => a.name.localeCompare(b.name)).map(({ id, name }) => ({ label: name, value: id })),
                fields: {
                    name: { type: "text", name: t("blocks.panel.fieldName"), resolve: async (id: string) => (await panelOf(id)).name },
                    version: { type: "text", name: t("blocks.panel.version"), resolve: async (id: string) => (await panelOf(id)).version ?? "" },
                    enabled: { type: "boolean", name: t("blocks.panel.enabled"), resolve: async (id: string) => !(await panelOf(id)).disabled },
                    running: {
                        type: "boolean",
                        name: t("blocks.panel.running"),
                        description: t("blocks.panel.runningDescription"),
                        resolve: async (id: string) => {
                            await panelOf(id);
                            return engine.serviceRoots().some((root) => root.panelId === id);
                        },
                    },
                    update: {
                        type: "text",
                        name: t("blocks.panel.update"),
                        description: t("blocks.panel.updateDescription"),
                        optional: true,
                        resolve: async (id: string) => updateOf(await panelOf(id)),
                    },
                },
            },
            {
                id: "store-panel",
                name: t("blocks.storePanel.name"),
                icon: "storefront",
                category: PANELS,
                description: t("blocks.storePanel.description"),
                base: "text",
                choices: async () =>
                    [...(await store())].sort(([, a], [, b]) => a.name.localeCompare(b.name)).map(([id, { name }]) => ({ label: name, value: id })),
                fields: {
                    name: { type: "text", name: t("blocks.storePanel.fieldName"), resolve: async (id: string) => (await storePanelOf(id)).name },
                    description: { type: "text", name: t("blocks.storePanel.fieldDescription"), resolve: async (id: string) => (await storePanelOf(id)).description },
                    version: { type: "text", name: t("blocks.storePanel.version"), resolve: async (id: string) => (await storePanelOf(id)).version },
                    installed: {
                        type: "boolean",
                        name: t("blocks.storePanel.installed"),
                        resolve: async (id: string) => {
                            await storePanelOf(id);
                            return engine.panelPlace(id) !== null;
                        },
                    },
                },
            },
        ],
        values: [
            {
                id: "this-computer",
                name: t("blocks.thisComputer.name"),
                category: SYSTEM,
                icon: "computer",
                description: t("blocks.thisComputer.description"),
                text: t("blocks.thisComputer.text"),
                type: "computer",
                read: () => peers.ownId(),
            },
            {
                id: "computers",
                name: t("blocks.computers.name"),
                category: SYSTEM,
                icon: "devices",
                description: t("blocks.computers.description"),
                text: t("blocks.computers.text"),
                type: "list<computer>",
                read: () => peers.computers().map(({ id }) => id),
            },
            // what only a computer knows about itself: another one's are read there, through the Library's computer picker
            {
                id: "operating-system",
                name: t("blocks.operatingSystem.name"),
                category: SYSTEM,
                icon: "computer",
                description: t("blocks.operatingSystem.description"),
                text: t("blocks.operatingSystem.text"),
                type: "text",
                read: async () => {
                    const info = await getDetailedOsInfo();
                    return info.osVersion ? `${info.distroName ?? info.os} ${info.osVersion}` : (info.distroName ?? info.os);
                },
            },
            {
                id: "paperboard-version",
                name: t("blocks.paperboardVersion.name"),
                category: SYSTEM,
                icon: "info",
                description: t("blocks.paperboardVersion.description"),
                text: t("blocks.paperboardVersion.text"),
                type: "text",
                read: () => PAPERCRANE_VERSION,
            },
            {
                id: "system-usage",
                name: t("blocks.systemUsage.name"),
                category: SYSTEM,
                icon: "monitoring",
                description: t("blocks.systemUsage.description"),
                text: t("blocks.systemUsage.text"),
                type: "usage",
                read: async () => {
                    const report = await usageSampler.sample(() => usageRoots(engine));
                    return {
                        cpu: report.cpu ? Math.round((100 - report.cpu.idlePercent) * 10) / 10 : null,
                        "memory-used": report.memory.totalBytes - report.memory.availableBytes,
                        "memory-total": report.memory.totalBytes,
                        "disk-used": report.disk ? report.disk.totalBytes - report.disk.freeBytes : null,
                        "disk-total": report.disk?.totalBytes ?? null,
                        uptime: report.uptimeSeconds * 1000,
                    };
                },
            },
            {
                id: "problems",
                name: t("blocks.problems.name"),
                category: SYSTEM,
                icon: "error",
                description: t("blocks.problems.description"),
                text: t("blocks.problems.text"),
                type: "list<problem>",
                read: () =>
                    Object.entries(problemsFor(engine).every())
                        .flatMap(([panel, problems]) => problems.map(({ title, message, at }) => ({ panel, title, message, at })))
                        .sort((a, b) => b.at - a.at),
            },
            {
                id: "installed-panels",
                name: t("blocks.installedPanels.name"),
                category: PANELS,
                icon: "widgets",
                description: t("blocks.installedPanels.description"),
                text: t("blocks.installedPanels.text"),
                type: "list<panel>",
                read: async () => (await installed()).sort((a, b) => a.name.localeCompare(b.name)).map(({ id }) => id),
            },
            {
                id: "available-updates",
                name: t("blocks.availableUpdates.name"),
                category: PANELS,
                icon: "update",
                description: t("blocks.availableUpdates.description"),
                text: t("blocks.availableUpdates.text"),
                type: "list<panel>",
                read: async () => {
                    const panels = (await installed()).sort((a, b) => a.name.localeCompare(b.name));
                    const updates = await Promise.all(panels.map(updateOf));
                    return panels.filter((_, i) => updates[i] !== null).map(({ id }) => id);
                },
            },
            {
                id: "store-panels",
                name: t("blocks.storePanels.name"),
                category: PANELS,
                icon: "storefront",
                description: t("blocks.storePanels.description"),
                text: t("blocks.storePanels.text"),
                type: "list<store-panel>",
                read: async () => [...(await store())].sort(([, a], [, b]) => a.name.localeCompare(b.name)).map(([id]) => id),
            },
        ],
        commands: [
            {
                id: "add-panel",
                name: t("blocks.addPanel.name"),
                category: PANELS,
                icon: "add_circle",
                description: t("blocks.addPanel.description"),
                text: t("blocks.addPanel.text"),
                inputs: { panel: { type: "store-panel", name: t("blocks.addPanel.panel") } },
                output: "panel",
                run: async ({ panel }: { panel: string }) => {
                    if (engine.panelPlace(panel) !== null) throw new Error(t("blocks.errors.alreadyInstalled", { name: (await panelOf(panel)).name }));
                    return (await installPanelHere(parts, panel, {})).id;
                },
            },
            {
                id: "remove-panel",
                name: t("blocks.removePanel.name"),
                category: PANELS,
                icon: "delete",
                description: t("blocks.removePanel.description"),
                dangerous: true,
                text: t("blocks.removePanel.text"),
                inputs: { panel: { type: "panel", name: t("blocks.removePanel.panel") } },
                run: async ({ panel }: { panel: string }) => {
                    await panelOf(panel);
                    const { packagesWarning } = await uninstallPanelHere(parts, panel, false);
                    // the panel is gone, and what it left behind is said where the flow ran
                    if (packagesWarning) throw new Error(t("blocks.errors.removedBut", { warning: packagesWarning }));
                },
            },
            {
                id: "update-panel",
                name: t("blocks.updatePanel.name"),
                category: PANELS,
                icon: "update",
                description: t("blocks.updatePanel.description"),
                text: t("blocks.updatePanel.text"),
                inputs: { panel: { type: "panel", name: t("blocks.updatePanel.panel") } },
                output: "panel",
                run: async ({ panel }: { panel: string }) => {
                    const release = await releaseOf(await panelOf(panel));
                    if (!release) return panel;
                    if (release.waits) throw new Error(release.waits);
                    await updatePanelHere(parts, panel, { version: release.version, sha256: release.sha256 });
                    return panel;
                },
            },
            {
                id: "enable-panel",
                name: t("blocks.enablePanel.name"),
                category: PANELS,
                icon: "play_circle",
                description: t("blocks.enablePanel.description"),
                text: t("blocks.enablePanel.text"),
                inputs: { panel: { type: "panel", name: t("blocks.enablePanel.panel") } },
                run: async ({ panel }: { panel: string }) => {
                    await panelOf(panel);
                    await engine.setPanelEnabled(panel, true, false);
                },
            },
            {
                id: "disable-panel",
                name: t("blocks.disablePanel.name"),
                category: PANELS,
                icon: "block",
                description: t("blocks.disablePanel.description"),
                text: t("blocks.disablePanel.text"),
                inputs: { panel: { type: "panel", name: t("blocks.disablePanel.panel") } },
                run: async ({ panel }: { panel: string }) => {
                    await panelOf(panel);
                    await engine.setPanelEnabled(panel, false, true);
                },
            },
            {
                id: "restart-panel",
                name: t("blocks.restartPanel.name"),
                category: PANELS,
                icon: "restart_alt",
                description: t("blocks.restartPanel.description"),
                text: t("blocks.restartPanel.text"),
                inputs: { panel: { type: "panel", name: t("blocks.restartPanel.panel") } },
                run: async ({ panel }: { panel: string }) => {
                    const { name } = await panelOf(panel);
                    if (!(await engine.restartPanelService(panel))) throw new Error(t("blocks.errors.noService", { name }));
                },
            },
        ],
        events: [
            {
                id: "panel-added",
                name: t("blocks.panelAdded.name"),
                category: PANELS,
                icon: "add_circle",
                description: t("blocks.panelAdded.description"),
                text: t("blocks.panelAdded.text"),
                values: { panel: { type: "panel", name: t("blocks.panelAdded.panel") } },
            },
            {
                id: "panel-removed",
                name: t("blocks.panelRemoved.name"),
                category: PANELS,
                icon: "delete",
                description: t("blocks.panelRemoved.description"),
                text: t("blocks.panelRemoved.text"),
                values: {
                    id: { type: "text", name: t("blocks.panelRemoved.id") },
                    name: { type: "text", name: t("blocks.panelRemoved.panelName") },
                },
            },
            {
                id: "panel-updated",
                name: t("blocks.panelUpdated.name"),
                category: PANELS,
                icon: "update",
                description: t("blocks.panelUpdated.description"),
                text: t("blocks.panelUpdated.text"),
                values: {
                    panel: { type: "panel", name: t("blocks.panelUpdated.panel") },
                    from: { type: "text", name: t("blocks.panelUpdated.from") },
                },
            },
        ],
    };
}

/**
 * Registers the blocks with `host` and fires the panel events as the
 * installed panels change, however they did (this computer, another one
 * through the keeper, a panel linked by hand). Returns what stops it.
 */
export function startSelfBlocks(parts: SelfBlocksParts, host: BlocksHost): { handle: BlocksHandle; stop: () => void; ready: Promise<void> } {
    const handle = hostedBlocks(CORE_BLOCKS_PANEL, host);
    let known: Map<string, { name: string; version: string }> | null = null;
    let reading: Promise<void> = Promise.resolve();
    let stopped = false;
    const read = async () => {
        const now = new Map((await parts.engine.listPanels()).panels.map(({ id, name, version }) => [id, { name, version: version ?? "" }]));
        const before = known;
        known = now;
        if (!before || stopped) return;
        const fired: Promise<void>[] = [];
        for (const [id, panel] of now) {
            const was = before.get(id);
            if (!was) fired.push(handle.fire("panel-added", { panel: id }));
            else if (was.version !== panel.version) fired.push(handle.fire("panel-updated", { panel: id, from: was.version }));
        }
        for (const [id, { name }] of before) if (!now.has(id)) fired.push(handle.fire("panel-removed", { id, name }));
        await Promise.all(fired);
    };
    const reread = () => {
        // one read at a time, so each change is compared with the one before it
        reading = reading.then(read).catch((err: unknown) => {
            // quiet: the panel list shows a panel that can't be read; the next change compares again
            logger.warn("[Blocks] couldn't compare the installed panels for the panel events:", err);
        });
        return reading;
    };
    const offPanels = parts.engine.onPanelsChanged(() => void reread());
    const ready = handle.register(() => selfBlocks(parts)).then(reread);
    return {
        handle,
        ready,
        stop: () => {
            stopped = true;
            offPanels();
        },
    };
}
