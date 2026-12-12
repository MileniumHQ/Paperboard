import { minecraftSoftware } from "../../games/minecraft/index";
import type { ServerPage } from "../server";
import type { ServerCalls } from "../api";
import { getEcosystem, listProjectVersions, pluginDirName, searchModrinth } from "../plugins";
import { discardUpload, listAdded, pickFiles, type UploadOutcome } from "./upload";
import { modrinthHits, modrinthSource } from "./sources";
import type { AddonKind, AddonListing, InstalledAddon } from "./kind";
import { versionLabel } from "./presentation";
import { t } from "../../lang";

// Plugins on a plugin server, mods on a mod loader: the same tab, the same
// folder rules, a different word. Installing runs here in the page (lib/plugins);
// listing and removing belong to the service.

type Listed = Awaited<ReturnType<ServerCalls["listInstalledPlugins"]>>["plugins"];

export const pluginTitle = (filename: string) => filename.replace(/\.jar$/i, "");

/** the version a record or the jar itself gives, or what is known instead */
function pluginFooter(entry: Listed[number]): string {
    const version = entry.record?.version ?? entry.described?.version;
    if (version) return versionLabel(version);
    if (entry.described?.error) return t("lib.addons.plugins.unreadableJar", { error: entry.described.error });
    return entry.uploaded ? t("lib.addons.shared.uploadedByYou") : t("lib.addons.plugins.unknownVersion");
}

export function installedPlugins(plugins: Listed): InstalledAddon[] {
    return plugins.map((entry) => ({
        id: entry.filename,
        title: entry.record?.title ?? entry.record?.slug ?? entry.described?.name ?? pluginTitle(entry.filename),
        subtitle: entry.filename,
        iconUrl: entry.record?.iconUrl,
        badge: entry.uploaded ? { label: t("lib.addons.shared.uploaded"), variant: "monochrome" } : { label: t("lib.addons.shared.installed"), variant: "success" },
        footer: pluginFooter(entry),
        // a GeyserMC build has no Modrinth page to open
        project: entry.record && !entry.record.source ? { projectId: entry.record.projectId, slug: entry.record.slug } : undefined,
        version: entry.record?.version,
        uploaded: entry.uploaded === true,
    }));
}

export function pluginsKind(server: ServerPage): AddonKind {
    const { calls, files, serverSoftware, serverVersion } = server;
    const isMods = () => getEcosystem(minecraftSoftware(serverSoftware()))?.kind === "mod";
    return {
    get title() {
        return isMods() ? t("lib.addons.plugins.titleMods") : t("lib.addons.plugins.titlePlugins");
    },
    icon: "extension",
    glyph: "extension",
    get noun() {
        return isMods() ? t("lib.addons.plugins.nounMod") : t("lib.addons.plugins.nounPlugin");
    },
    get nouns() {
        return isMods() ? t("lib.addons.plugins.nounsMod") : t("lib.addons.plugins.nounsPlugin");
    },
    source: modrinthSource("project", "https://modrinth.com"),
    searchScope: () => t("lib.addons.plugins.searchScope"),
    emptySearch: () => (isMods() ? t("lib.addons.plugins.emptySearchMods") : t("lib.addons.plugins.emptySearchPlugins")),
    get installedTitle() {
        return isMods() ? t("lib.addons.plugins.installedMods") : t("lib.addons.plugins.installedPlugins");
    },
    resultBadge: t("lib.addons.shared.installed"),
    watch: () => [minecraftSoftware(serverSoftware()), serverVersion()],

    async list(): Promise<AddonListing> {
        // service-owned (service/plugins.ts): listing verifies hashes against install records
        const { plugins, warning } = await calls.listInstalledPlugins();
        const dir = pluginDirName(minecraftSoftware(serverSoftware()));
        return {
            items: installedPlugins(plugins),
            warning: warning ? { title: t("lib.addons.plugins.listWarning", { dir }), message: warning } : undefined,
            meta: undefined,
        };
    },
    listFailureTitle: () => t("lib.addons.plugins.listFailed", { dir: pluginDirName(minecraftSoftware(serverSoftware())) }),

    search: async (query, signal) => modrinthHits(await searchModrinth(server, query, signal)),
    async versions(projectId) {
        return (await listProjectVersions(server, projectId)).map((option) => ({
            id: option.versionId,
            label: option.recommended ? t("lib.addons.plugins.recommendedVersion", { version: option.versionNumber || "?" }) : `v${option.versionNumber || "?"}`,
            recommended: option.recommended,
        }));
    },

    detail: true,
    itemClick: "detail",

    upload: {
        get sources() {
            return [isMods()
                ? pickFiles(files, t("lib.addons.plugins.uploadMods"), t("lib.addons.plugins.mods"), ["jar"])
                : pickFiles(files, t("lib.addons.plugins.uploadPlugins"), t("lib.addons.plugins.plugins"), ["jar"])];
        },
        get failureTitle() {
            return isMods() ? t("lib.addons.plugins.uploadModsFailed") : t("lib.addons.plugins.uploadPluginsFailed");
        },
        commit: (stage) => calls.uploadPlugins({ stage }),
        discard: discardUpload(calls),
        describe: (result) => ({
            title: t("lib.addons.shared.added"),
            message: t("lib.addons.plugins.addedMessage", { names: listAdded((result as UploadOutcome).added) }),
        }),
    },

    install: {
        title: (target) => t("lib.addons.shared.installTitle", { title: target.title }),
        action: t("common.install"),
        busyAction: t("lib.addons.shared.installing"),
        icon: "download",
        errorTitle: (target) => t("lib.addons.shared.installFailed", { title: target.title }),
        noVersions: () => ({
            title: t("lib.addons.shared.noCompatibleBuild"),
            text: isMods() ? t("lib.addons.plugins.noBuildMod", { version: serverVersion() }) : t("lib.addons.plugins.noBuildPlugin", { version: serverVersion() }),
        }),
        run: (target, versionId, payload) =>
            calls.installPluginVersion({
                projectId: target.projectId,
                slug: target.slug,
                title: target.title,
                iconUrl: target.iconUrl,
                versionId,
                includeOptionalKeys: Array.isArray(payload) ? (payload as string[]) : [],
            }),
    },

    remove: {
        title: (item) => t("lib.addons.plugins.uninstallTitle", { name: item.id }),
        action: t("common.uninstall"),
        busyAction: t("lib.addons.shared.uninstalling"),
        errorTitle: (item) => t("lib.addons.plugins.uninstallFailed", { name: item.id }),
        describe: () =>
            t("lib.addons.plugins.uninstallDescribe", { dir: pluginDirName(minecraftSoftware(serverSoftware())) }),
        // service-owned: trash-first delete, never a bare fileApi.delete
        run: (item) => calls.deletePlugin({ filename: item.id }).then(() => undefined),
    },
    };
}
