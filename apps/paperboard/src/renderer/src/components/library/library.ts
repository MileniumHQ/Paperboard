import { createComputed, createMemo, createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { createRead, showError } from "@mileniumhq/paperui";
import { panelsApi, registryUrl } from "@mileniumhq/paperapi";
import { mergeRegistryWithInstalled, storeDescriptionIn, storeListingIn, type PanelItem, type RegistryPanelRecord, type StoreListing, type StoreScreenshot } from "@mileniumhq/paperapi/internal";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { panelUrl } from "../../lib/shell";
import { launcherPanels, type LauncherComputer } from "../launcher/launcherPanels";
import { t } from "../../../../shared/lang";

// an icon slower than this arrives after the list instead of holding it back
const ICON_WAIT_MS = 3_000;

/** The registry hosts every image its records name; one placed anywhere else is dropped, never loaded. */
function registryImage(url: string | undefined, registry: string): string | undefined {
    return url?.startsWith(`${new URL(registry).origin}/`) ? url : undefined;
}

/** A published listing in the language on screen, showing only the pictures the registry hosts. */
function registryListing(store: StoreListing, registry: string): StoreListing {
    const listing = storeListingIn(store, currentLanguage());
    const screenshots = listing.screenshots.flatMap((shot): StoreScreenshot[] => {
        const light = registryImage(shot.light, registry);
        if (!light) return [];
        return [{ light, dark: registryImage(shot.dark, registry), alt: shot.alt }];
    });
    return { ...listing, screenshots };
}

export interface LibraryPanel extends PanelItem {
    /** the computer whose installed copy opens; unset when none has it */
    installedOn?: string;
    /** the icon's picture, when the panel has one */
    picture?: string;
    /** the registry publishes it; false for a panel only this person has */
    listed: boolean;
}

/** Publisher and source are independent facts: an unknown publisher never borrows the registry's name. */
export function publisherLabel(panel: PanelItem): string {
    return panel.publisher || t("library.noPublisher");
}

/** a screenshot as the theme on screen shows it: one with no dark picture shows its light one */
export function shotPicture(shot: StoreScreenshot, dark: boolean): string {
    return dark ? shot.dark ?? shot.light : shot.light;
}

/** what stands for a panel with no picture: its icon when that is a glyph's name */
export function panelGlyph(panel: PanelItem): string {
    return panel.icon && !/[./]/.test(panel.icon) ? panel.icon : "dashboard";
}

/** an install under way: how much has arrived, or null before that is known */
export interface LibraryInstall {
    percent: number | null;
}

export interface LibraryOptions {
    computers: () => readonly LauncherComputer[];
    panelsByComputer: () => Record<string, PanelItem[]>;
    /** the computer that adds a panel, for the others to follow */
    installTo: () => string;
    refreshPanels: (computerId: string) => Promise<void>;
}

/** the icons drawn and ready, so the list comes in whole */
async function loadIcons(urls: string[]): Promise<void> {
    const loads = urls.map((url) => {
        const image = new Image();
        image.src = url;
        // quiet: a picture that can't load is the card's to show
        return image.decode().catch(() => undefined);
    });
    await Promise.race([Promise.all(loads), new Promise((resolve) => setTimeout(resolve, ICON_WAIT_MS))]);
}

// What the registry publishes, beside what is installed. Read when the
// library is first opened and again each time it is, over what it last
// showed, so only the first opening waits.
export function createLibrary(options: LibraryOptions) {
    const [wanted, setWanted] = createSignal<number | undefined>(undefined);
    const read = createRead(
        async (): Promise<{ published: Record<string, RegistryPanelRecord>; registry: string }> => {
            // this computer's registry, the one Settings › Endpoints names
            const registry = await registryUrl();
            const published = await panelsApi.published();
            await loadIcons(Object.values(published).flatMap((record) => registryImage(record.iconUrl, registry) ?? []));
            return { published, registry };
        },
        { source: wanted },
    );

    const merged = createMemo((): LibraryPanel[] => {
        const value = read.value();
        if (!value) return [];
        const { published, registry } = value;
        const installed = launcherPanels(options.computers(), options.panelsByComputer());
        const copies = new Map(installed.map((copy) => [copy.id, copy]));
        return mergeRegistryWithInstalled(published, installed.map((copy) => copy.panel), registry).map((panel) => {
            const copy = copies.get(panel.id);
            const own = copy && panel.icon?.includes(".") ? panelUrl(copy.computerId, panel.id, panel.icon) : undefined;
            return {
                ...panel,
                description: storeDescriptionIn(panel.store, panel.description, currentLanguage()),
                // a computer's own list still holds it, and reconciling would write over it there
                widgets: undefined,
                store: panel.store && registryListing(panel.store, registry),
                installedOn: copy?.computerId,
                picture: own ?? registryImage(panel.iconUrl, registry),
                listed: panel.id in published,
            };
        });
    });

    // New ones first, by name. The order is settled as the library opens: a
    // panel installed from it stays where it was pressed, and one that turns
    // up meanwhile goes last.
    const [settled, setSettled] = createSignal<string[]>([]);
    const [panels, setPanels] = createStore<LibraryPanel[]>([]);
    createComputed(() => {
        const place = new Map(settled().map((id, index) => [id, index]));
        const sorted = [...merged()].sort((a, b) => {
            const at = place.get(a.id);
            const bt = place.get(b.id);
            if (at !== undefined || bt !== undefined) return (at ?? Infinity) - (bt ?? Infinity);
            return Number(Boolean(a.installedOn)) - Number(Boolean(b.installedOn)) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
        });
        setPanels(reconcile(sorted, { key: "id" }));
    });
    const settle = () => setSettled([]);
    createComputed(() => {
        if (settled().length === 0 && panels.length > 0) setSettled(panels.map((panel) => panel.id));
    });

    const [installs, setInstalls] = createStore<Record<string, LibraryInstall | undefined>>({});
    const install = async (panel: LibraryPanel) => {
        if (installs[panel.id]) return;
        const computerId = options.installTo();
        setInstalls(panel.id, { percent: null });
        try {
            await panelsApi.install(panel.id, computerId, {
                onProgress: (progress) => setInstalls(panel.id, { percent: progress.stage === "downloading" ? progress.percent : null }),
            });
            await options.refreshPanels(computerId);
        } catch (err) {
            showError(t("library.addFailed", { name: panel.name }), err);
        } finally {
            setInstalls(panel.id, undefined);
        }
    };

    return {
        panels,
        installs,
        install,
        loaded: () => read.value() !== undefined,
        error: read.error,
        reload: () => void read.reload(),
        /** the library is opening: what it shows is read again */
        open: () => {
            settle();
            setWanted((times) => (times ?? 0) + 1);
        },
    };
}

export type Library = ReturnType<typeof createLibrary>;
