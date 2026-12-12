import { createSignal } from "solid-js";
import { formatBytes } from "@mileniumhq/paperui";
import type { ServerPage } from "../server";
import { formatCount } from "./presentation";
import { discardUpload, listAdded, pickFiles } from "./upload";
import type { WorkshopItem, WorkshopMeta, WorkshopPage } from "../../games/steam/modscan";
import type { InstalledMod } from "../../games/terraria/modStore";
import type { AddonHit, AddonKind, AddonListing, AddonNotice, AddonSource, InstalledAddon } from "./kind";
import { t } from "../../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

// tModLoader's Mods: the Steam Workshop through modscan, searched and
// installed by the service (modscan sends no CORS headers, and SteamCMD runs
// there). The Workshop gives one build per item, so there is no version to
// choose; the service picks the folder this server's tModLoader can load.

/** what a mod change reports: its own result, and whether a running server must restart to load it */
export interface ModChange<T> {
    result: T;
    restart: boolean;
}

const STEAM = "https://store.steampowered.com/";

const formatDate = (seconds: number) =>
    new Date(seconds * 1000).toLocaleDateString(currentLanguage(), { year: "numeric", month: "short", day: "numeric" });


/** Steam's short descriptions are plain text; markdown must not read them as syntax */
const escapeMarkdown = (text: string) => text.replace(/([\\`*_{}[\]()#+\-.!|>~<])/g, "\\$1");

/** A card's blurb: authors open their short descriptions with banner and link addresses, which say nothing there */
export const cardDescription = (text: string) => text.replace(/\bhttps?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim();

export const workshopHits = (items: WorkshopItem[]): AddonHit[] =>
    items.map((item) => ({
        projectId: item.id,
        slug: item.id,
        title: item.title,
        description: cardDescription(item.description),
        iconUrl: item.previewImageUrl ?? undefined,
        dependencies: item.children ?? undefined,
        stat:
            item.subscriptions === null
                ? t("lib.addons.workshop.updated", { date: formatDate(item.timeUpdated) })
                : t("lib.addons.workshop.subscribers", { count: formatCount(item.subscriptions) }),
    }));

/** the Workshop as the server's service reads it, and what its answers said */
function workshop(calls: ServerPage["calls"]) {
    // Valve's terms ask for the attribution wherever results are; the last answer's
    // meta is what the search card shows
    const [meta, setMeta] = createSignal<WorkshopMeta | null>(null);
    // what the last answers said about each item, for its page and its version line
    const known = new Map<string, WorkshopItem>();
    const remember = (page: WorkshopPage) => {
        setMeta(page.meta);
        for (const item of page.items) known.set(item.id, item);
        return page.items;
    };
    const lookup = async (ids: string[]) => remember(await calls.terrariaModItems({ ids }));
    const item = async (id: string): Promise<WorkshopItem> => {
        const found = known.get(id) ?? (await lookup([id])).find((i) => i.id === id);
        if (!found) throw new Error(t("lib.addons.workshop.noItem", { id }));
        return found;
    };
    return { meta, remember, lookup, item };
}

const workshopSource = (steam: ReturnType<typeof workshop>): AddonSource => ({
    name: "Steam Workshop",
    pictures: "steam-workshop",
    url: "https://steamcommunity.com/app/1281930/workshop/",
    pageLabel: t("lib.addons.workshop.openPage"),
    pageUrl: (target) => `https://steamcommunity.com/sharedfiles/filedetails/?id=${target.projectId}`,
    async project(target) {
        const item = await steam.item(target.projectId);
        return {
            title: item.title,
            description: item.description,
            iconUrl: item.previewImageUrl ?? undefined,
            body: escapeMarkdown(item.description),
            // an author's own hosts; nothing reviews them
            allowImages: false,
            // the description is BBCode, escaped into plain text
            allowHtml: false,
            info: [
                { label: t("lib.addons.info.subscribers"), value: item.subscriptions === null ? t("common.unknown") : formatCount(item.subscriptions) },
                { label: t("lib.addons.info.favorites"), value: item.favorites === null ? t("common.unknown") : formatCount(item.favorites) },
                { label: t("lib.addons.info.lastUpdated"), value: formatDate(item.timeUpdated) },
                { label: t("lib.addons.info.size"), value: formatBytes(item.fileSize) },
                { label: t("lib.addons.info.tags"), value: item.tags.length ? item.tags.join(", ") : t("lib.addons.info.none") },
            ],
        };
    },
    notices(): AddonNotice[] {
        const terms = steam.meta();
        if (!terms) return [];
        return [
            { text: "", link: { label: terms.attribution, href: terms.source || STEAM } },
            { text: terms.disclaimer },
            { text: terms.legal },
        ];
    },
});

export function installedMods(mods: InstalledMod[]): InstalledAddon[] {
    return mods.map((mod) => {
        const title = mod.record?.title ?? mod.info?.displayName ?? mod.file.replace(/\.tmod$/, "");
        const uploaded = mod.record?.uploaded === true;
        return {
            id: mod.file,
            title,
            subtitle: mod.file,
            iconUrl: mod.record?.previewImageUrl ?? undefined,
            badge: !mod.info
                ? { label: t("lib.addons.workshop.unreadable"), variant: "warning" }
                : !mod.enabled
                  ? { label: t("lib.addons.workshop.off"), variant: "warning" }
                  : uploaded
                    ? { label: t("lib.addons.shared.uploaded"), variant: "monochrome" }
                    : { label: t("lib.addons.shared.installed"), variant: "success" },
            footer: !mod.info
                ? (mod.problem ?? t("lib.addons.workshop.notAMod"))
                : !mod.enabled
                  ? t("lib.addons.workshop.disabled")
                  : `v${mod.info.version}`,
            project: mod.record?.workshopId ? { projectId: mod.record.workshopId, slug: mod.record.workshopId } : undefined,
            version: mod.info?.version,
            uploaded,
        };
    });
}

/** the notice after a change: what it did, and when the server loads it */
export const changeMessage = (did: string, restart: boolean) =>
    restart ? t("lib.addons.workshop.changeRestart", { did }) : t("lib.addons.workshop.changeNextStart", { did });

/** the Mods tab's kind, and what a mod requires, as the server's service installs it */
export function workshopMods({ calls, files, serverVersion }: ServerPage): { kind: AddonKind; requiredChain(ids: string[]): Promise<WorkshopItem[]> } {
    const steam = workshop(calls);
    /** what `ids` require, and what that requires in turn */
    const requiredChain = async (ids: string[]) => {
        const found = new Map<string, WorkshopItem>();
        for (let next = ids, round = 0; next.length > 0 && round < 8; round++) {
            const items = await steam.lookup(next);
            const missing = next.filter((id) => !items.some((i) => i.id === id));
            if (missing.length > 0) throw new Error(t("lib.addons.workshop.noRequired", { ids: missing.join(", ") }));
            for (const item of items) found.set(item.id, item);
            next = [...new Set(items.flatMap((i) => i.children ?? []))].filter((id) => !found.has(id));
        }
        return [...found.values()];
    };
    const kind: AddonKind = {
    title: t("lib.addons.workshop.title"),
    icon: "extension",
    glyph: "extension",
    noun: t("lib.addons.plugins.nounMod"),
    nouns: t("lib.addons.plugins.nounsMod"),
    source: workshopSource(steam),
    searchScope: () => t("lib.addons.workshop.searchScope"),
    emptySearch: () => t("lib.addons.plugins.emptySearchMods"),
    installedTitle: t("lib.addons.plugins.installedMods"),
    resultBadge: t("lib.addons.shared.installed"),

    async list(): Promise<AddonListing> {
        const { mods } = await calls.terrariaMods();
        return { items: installedMods(mods), meta: undefined };
    },
    listFailureTitle: () => t("lib.addons.workshop.listFailed"),

    async search(query, signal) {
        const page = await calls.terrariaModSearch({
            query,
            sort: query ? "relevance" : "subscriptions",
        });
        if (signal.aborted) return [];
        return workshopHits(steam.remember(page));
    },
    async versions(projectId) {
        const item = await steam.item(projectId);
        // one upload per item; the service picks the folder built for this tModLoader
        return [{ id: "latest", label: t("lib.addons.workshop.latest", { date: formatDate(item.timeUpdated) }), recommended: true }];
    },

    detail: true,
    itemClick: "detail",

    upload: {
        sources: [pickFiles(files, t("lib.addons.plugins.uploadMods"), t("lib.addons.plugins.mods"), ["tmod"])],
        failureTitle: t("lib.addons.plugins.uploadModsFailed"),
        // checking the files and their references waits on any running change
        commit: (stage) => calls.terrariaModUpload({ stage }),
        discard: discardUpload(calls),
        describe: (outcome) => {
            const { result, restart } = outcome as ModChange<{ added: string[] }>;
            return {
                title: t("lib.addons.shared.added"),
                message: changeMessage(t("lib.addons.workshop.addedOn", { names: listAdded(result.added), count: result.added.length }), restart),
            };
        },
    },

    install: {
        title: (target) => t("lib.addons.shared.installTitle", { title: target.title }),
        action: t("common.install"),
        busyAction: t("lib.addons.shared.installing"),
        icon: "download",
        errorTitle: (target) => t("lib.addons.shared.installFailed", { title: target.title }),
        noVersions: () => ({ title: t("lib.addons.workshop.nothingToInstall"), text: t("lib.addons.workshop.noFile", { version: serverVersion() }) }),
        // SteamCMD's first run updates itself, then downloads; minutes, not seconds
        run: (target, _versionId, payload) =>
            calls.terrariaModInstall({ id: target.projectId, dependencies: Array.isArray(payload) ? payload : (target.dependencies ?? []) }),
    },

    remove: {
        title: (item) => t("lib.addons.plugins.uninstallTitle", { name: item.title }),
        action: t("common.uninstall"),
        busyAction: t("lib.addons.shared.uninstalling"),
        errorTitle: (item) => t("lib.addons.plugins.uninstallFailed", { name: item.title }),
        describe: () => t("lib.addons.workshop.uninstallDescribe"),
        run: async (item) => {
            await calls.terrariaModRemove({ file: item.id });
        },
    },
    };
    return { kind, requiredChain };
}
