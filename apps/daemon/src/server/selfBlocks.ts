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

const SYSTEM = "System";
const PANELS = "Panels";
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
    const store = storeReader(engine);
    const newer = releaseReader(engine);

    const installed = async (): Promise<PanelManifest[]> => (await engine.listPanels()).panels;
    const panelOf = async (id: string): Promise<PanelManifest> => {
        const panel = (await installed()).find((one) => one.id === id);
        if (!panel) throw new Error(`${id} isn't installed on this computer`);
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
        if (!panel) throw new Error(`The store has no panel ${id}`);
        return panel;
    };
    const computerOf = (id: string) => {
        const computer = peers.computers().find((one) => one.id === id);
        if (!computer) throw new Error("That computer isn't paired with this one");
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
                name: "Computer",
                icon: "computer",
                category: SYSTEM,
                description: "This computer, or one paired with it",
                base: "text",
                choices: () => peers.computers().map(({ id, name }) => ({ label: name, value: id })),
                fields: {
                    name: { type: "text", name: "Name", resolve: (id: string) => computerOf(id).name },
                    online: {
                        type: "boolean",
                        name: "Is Online",
                        description: "Whether it answered when it was last asked",
                        resolve: (id: string) => computerOf(id).isThis || !peers.isDown(id),
                    },
                    this: { type: "boolean", name: "Is This Computer", resolve: (id: string) => computerOf(id).isThis },
                },
            },
            {
                id: "usage",
                name: "System Usage",
                icon: "monitoring",
                category: SYSTEM,
                description: "How busy a computer is",
                base: "object",
                fields: {
                    cpu: { type: "number", name: "CPU Used (%)", description: "Percent of the processor in use; nothing when it couldn't be measured", optional: true },
                    "memory-used": { type: "number", name: "Memory Used (bytes)" },
                    "memory-total": { type: "number", name: "Memory Total (bytes)" },
                    "disk-used": { type: "number", name: "Disk Used (bytes)", description: "On the drive Paperboard keeps its data on; nothing when it can't be read", optional: true },
                    "disk-total": { type: "number", name: "Disk Total (bytes)", description: "Nothing when it can't be read", optional: true },
                    uptime: { type: "duration", name: "Uptime", description: "How long the computer has been on" },
                },
            },
            {
                id: "problem",
                name: "Problem",
                icon: "error",
                category: SYSTEM,
                description: "Something that went wrong in a panel, kept until it's fixed or dismissed",
                base: "object",
                fields: {
                    panel: { type: "panel", name: "Panel" },
                    title: { type: "text", name: "Title", description: "What failed" },
                    message: { type: "text", name: "Message", description: "Why, in the failure's own words" },
                    at: { type: "timestamp", name: "Reported At" },
                },
            },
            {
                id: "panel",
                name: "Panel",
                icon: "widgets",
                category: PANELS,
                description: "A panel installed on this computer",
                base: "text",
                choices: async () =>
                    (await installed()).sort((a, b) => a.name.localeCompare(b.name)).map(({ id, name }) => ({ label: name, value: id })),
                fields: {
                    name: { type: "text", name: "Name", resolve: async (id: string) => (await panelOf(id)).name },
                    version: { type: "text", name: "Version", resolve: async (id: string) => (await panelOf(id)).version ?? "" },
                    enabled: { type: "boolean", name: "Is Enabled", resolve: async (id: string) => !(await panelOf(id)).disabled },
                    running: {
                        type: "boolean",
                        name: "Is Running",
                        description: "Whether its service is up; false for a panel without one",
                        resolve: async (id: string) => {
                            await panelOf(id);
                            return engine.serviceRoots().some((root) => root.panelId === id);
                        },
                    },
                    update: {
                        type: "text",
                        name: "Newer Version",
                        description: "The store's newer version; nothing when it's up to date",
                        optional: true,
                        resolve: async (id: string) => updateOf(await panelOf(id)),
                    },
                },
            },
            {
                id: "store-panel",
                name: "Store Panel",
                icon: "storefront",
                category: PANELS,
                description: "A panel in the store, installed or not",
                base: "text",
                choices: async () =>
                    [...(await store())].sort(([, a], [, b]) => a.name.localeCompare(b.name)).map(([id, { name }]) => ({ label: name, value: id })),
                fields: {
                    name: { type: "text", name: "Name", resolve: async (id: string) => (await storePanelOf(id)).name },
                    description: { type: "text", name: "Description", resolve: async (id: string) => (await storePanelOf(id)).description },
                    version: { type: "text", name: "Newest Version", resolve: async (id: string) => (await storePanelOf(id)).version },
                    installed: {
                        type: "boolean",
                        name: "Is Installed",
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
                name: "This Computer",
                category: SYSTEM,
                icon: "computer",
                description: "The computer these blocks run on",
                text: "this computer",
                type: "computer",
                read: () => peers.ownId(),
            },
            {
                id: "computers",
                name: "All Computers",
                category: SYSTEM,
                icon: "devices",
                description: "This computer and every one paired with it, this one first",
                text: "all computers",
                type: "list<computer>",
                read: () => peers.computers().map(({ id }) => id),
            },
            // what only a computer knows about itself: another one's are read there, through the Library's computer picker
            {
                id: "operating-system",
                name: "Operating System",
                category: SYSTEM,
                icon: "computer",
                description: "The operating system this computer runs, and its version",
                text: "operating system",
                type: "text",
                read: async () => {
                    const info = await getDetailedOsInfo();
                    return info.osVersion ? `${info.distroName ?? info.os} ${info.osVersion}` : (info.distroName ?? info.os);
                },
            },
            {
                id: "paperboard-version",
                name: "Paperboard Version",
                category: SYSTEM,
                icon: "info",
                description: "The version of Paperboard this computer runs",
                text: "Paperboard version",
                type: "text",
                read: () => PAPERCRANE_VERSION,
            },
            {
                id: "system-usage",
                name: "System Usage",
                category: SYSTEM,
                icon: "monitoring",
                description: "How much of this computer's processor, memory and disk is in use",
                text: "system usage",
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
                name: "Panel Problems",
                category: SYSTEM,
                icon: "error",
                description: "What went wrong in this computer's panels, the latest first",
                text: "panel problems",
                type: "list<problem>",
                read: () =>
                    Object.entries(problemsFor(engine).every())
                        .flatMap(([panel, problems]) => problems.map(({ title, message, at }) => ({ panel, title, message, at })))
                        .sort((a, b) => b.at - a.at),
            },
            {
                id: "installed-panels",
                name: "Installed Panels",
                category: PANELS,
                icon: "widgets",
                description: "The panels installed on this computer, by name",
                text: "installed panels",
                type: "list<panel>",
                read: async () => (await installed()).sort((a, b) => a.name.localeCompare(b.name)).map(({ id }) => id),
            },
            {
                id: "available-updates",
                name: "Panels With Updates",
                category: PANELS,
                icon: "update",
                description: "The installed panels the store has a newer version of",
                text: "panels with updates",
                type: "list<panel>",
                read: async () => {
                    const panels = (await installed()).sort((a, b) => a.name.localeCompare(b.name));
                    const updates = await Promise.all(panels.map(updateOf));
                    return panels.filter((_, i) => updates[i] !== null).map(({ id }) => id);
                },
            },
            {
                id: "store-panels",
                name: "Store Panels",
                category: PANELS,
                icon: "storefront",
                description: "Every panel in the store, by name",
                text: "store panels",
                type: "list<store-panel>",
                read: async () => [...(await store())].sort(([, a], [, b]) => a.name.localeCompare(b.name)).map(([id]) => id),
            },
        ],
        commands: [
            {
                id: "add-panel",
                name: "Add Panel",
                category: PANELS,
                icon: "add_circle",
                description: "Installs a panel from the store on every paired computer",
                text: "Add panel {panel}",
                inputs: { panel: { type: "store-panel", name: "Panel" } },
                output: "panel",
                run: async ({ panel }: { panel: string }) => {
                    if (engine.panelPlace(panel) !== null) throw new Error(`${(await panelOf(panel)).name} is already installed`);
                    return (await installPanelHere(parts, panel, {})).id;
                },
            },
            {
                id: "remove-panel",
                name: "Remove Panel",
                category: PANELS,
                icon: "delete",
                description: "Uninstalls a panel from every paired computer; its settings and files are kept",
                dangerous: true,
                text: "Remove panel {panel}",
                inputs: { panel: { type: "panel", name: "Panel" } },
                run: async ({ panel }: { panel: string }) => {
                    await panelOf(panel);
                    const { packagesWarning } = await uninstallPanelHere(parts, panel, false);
                    // the panel is gone, and what it left behind is said where the flow ran
                    if (packagesWarning) throw new Error(`It was removed, but ${packagesWarning}`);
                },
            },
            {
                id: "update-panel",
                name: "Update Panel",
                category: PANELS,
                icon: "update",
                description: "Updates a panel to the store's newest version on every paired computer; does nothing when it's up to date, and fails while something important it runs holds its updates",
                text: "Update panel {panel}",
                inputs: { panel: { type: "panel", name: "Panel" } },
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
                name: "Enable Panel",
                category: PANELS,
                icon: "play_circle",
                description: "Lets this computer run a panel again",
                text: "Enable panel {panel}",
                inputs: { panel: { type: "panel", name: "Panel" } },
                run: async ({ panel }: { panel: string }) => {
                    await panelOf(panel);
                    await engine.setPanelEnabled(panel, true, false);
                },
            },
            {
                id: "disable-panel",
                name: "Disable Panel",
                category: PANELS,
                icon: "block",
                description: "Stops a panel and everything it runs on this computer, and keeps it from starting; its settings and files are kept",
                text: "Disable panel {panel}",
                inputs: { panel: { type: "panel", name: "Panel" } },
                run: async ({ panel }: { panel: string }) => {
                    await panelOf(panel);
                    await engine.setPanelEnabled(panel, false, true);
                },
            },
            {
                id: "restart-panel",
                name: "Restart Panel",
                category: PANELS,
                icon: "restart_alt",
                description: "Restarts a panel's service on this computer",
                text: "Restart panel {panel}",
                inputs: { panel: { type: "panel", name: "Panel" } },
                run: async ({ panel }: { panel: string }) => {
                    const { name } = await panelOf(panel);
                    if (!(await engine.restartPanelService(panel))) throw new Error(`${name} has no service to restart`);
                },
            },
        ],
        events: [
            {
                id: "panel-added",
                name: "When a Panel Is Added",
                category: PANELS,
                icon: "add_circle",
                description: "Fires when a panel is installed on this computer",
                text: "When a panel is added",
                values: { panel: { type: "panel", name: "Added Panel" } },
            },
            {
                id: "panel-removed",
                name: "When a Panel Is Removed",
                category: PANELS,
                icon: "delete",
                description: "Fires when a panel is uninstalled from this computer",
                text: "When a panel is removed",
                values: {
                    id: { type: "text", name: "Removed Panel ID" },
                    name: { type: "text", name: "Removed Panel Name" },
                },
            },
            {
                id: "panel-updated",
                name: "When a Panel Updates",
                category: PANELS,
                icon: "update",
                description: "Fires when a panel on this computer changes to another version",
                text: "When a panel updates",
                values: {
                    panel: { type: "panel", name: "Updated Panel" },
                    from: { type: "text", name: "Old Version" },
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
    const ready = handle.register(selfBlocks(parts)).then(reread);
    return {
        handle,
        ready,
        stop: () => {
            stopped = true;
            offPanels();
        },
    };
}
