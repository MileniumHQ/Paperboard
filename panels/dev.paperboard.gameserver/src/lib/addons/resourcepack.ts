import type { ServerPage } from "../server";
import { readServerPropertiesStrict } from "../properties";
import { searchProjects } from "../modrinth";
import type { ResourcePackView } from "../../service/resourcepack";
import { promptFromProperty, RESOURCEPACK_PROJECT_TYPE } from "../../core/resourcepack";
import { versionLabel } from "./presentation";
import { modrinthHits, modrinthSource } from "./sources";
import type { AddonKind, AddonListing, InstalledAddon } from "./kind";
import { t } from "../../lang";

// Resource Pack: one pack at a time, written to server.properties. The
// service points the pack's URL and sha1 at a Modrinth build or a pasted
// URL; players download it from there, so there is nothing to upload.
// Modrinth search runs in the page like the Datapacks tab's.

export interface PackSettings {
    require: boolean;
    prompt: string;
    id: string;
}

export interface ResourcePackMeta {
    view: ResourcePackView;
    settings: PackSettings;
}

export function currentPack(view: ResourcePackView): InstalledAddon | null {
    if (!view.url) return null;
    const selection = view.selection;
    return {
        id: "resource-pack",
        title: selection?.title ?? t("lib.addons.resourcePack.customTitle"),
        subtitle: view.url,
        iconUrl: selection?.iconUrl,
        badge: view.sha1 ? { label: t("lib.addons.resourcePack.verified"), variant: "success" } : { label: t("lib.addons.resourcePack.noSha1"), variant: "warning" },
        footer: selection?.version ? versionLabel(selection.version) : selection ? t("lib.addons.resourcePack.directUrl") : t("lib.addons.resourcePack.setOutside"),
        project: selection?.projectId && selection.slug ? { projectId: selection.projectId, slug: selection.slug } : undefined,
        version: selection?.version,
        uploaded: false,
    };
}

export const resourcePackKind = ({ calls, files, serverVersion }: ServerPage): AddonKind<ResourcePackMeta> => ({
    title: t("lib.addons.resourcePack.title"),
    icon: "texture",
    glyph: "texture",
    noun: t("lib.addons.resourcePack.noun"),
    nouns: t("lib.addons.resourcePack.nouns"),
    source: modrinthSource("resourcepack", "https://modrinth.com/resourcepacks"),
    searchScope: () => t("lib.addons.resourcePack.searchScope", { version: serverVersion() }),
    emptySearch: () => t("lib.addons.resourcePack.emptySearch", { version: serverVersion() }),
    installedTitle: t("lib.addons.resourcePack.installedTitle"),
    resultBadge: t("lib.addons.resourcePack.inUse"),
    watch: serverVersion,

    async list(): Promise<AddonListing<ResourcePackMeta>> {
        const [view, stored] = await Promise.all([calls.readResourcePack(), readServerPropertiesStrict(files)]);
        const current = currentPack(view);
        return {
            items: current ? [current] : [],
            meta: {
                view,
                settings: {
                    require: stored["require-resource-pack"] === "true",
                    prompt: promptFromProperty(stored["resource-pack-prompt"] ?? ""),
                    id: stored["resource-pack-id"] ?? "",
                },
            },
        };
    },
    listFailureTitle: () => t("lib.addons.resourcePack.listFailed"),

    async search(query, signal) {
        const mcVersion = serverVersion();
        if (!mcVersion) throw new Error(t("lib.addons.resourcePack.chooseVersion"));
        return modrinthHits(await searchProjects({ query, signal, facets: [[`project_type:${RESOURCEPACK_PROJECT_TYPE}`], [`versions:${mcVersion}`]] }));
    },
    async versions(projectId) {
        return (await calls.listResourcePackVersions({ projectId })).map((v) => ({ id: v.id, label: v.versionNumber || v.name }));
    },

    itemClick: "none",
    itemActions: [{ label: t("common.remove"), icon: "delete", does: "remove", variant: "danger" }],

    install: {
        title: (target) => t("lib.addons.resourcePack.useTitle", { title: target.title }),
        action: t("lib.addons.resourcePack.useAction"),
        busyAction: t("lib.addons.resourcePack.useBusy"),
        icon: "check",
        errorTitle: (target) => t("lib.addons.resourcePack.useFailed", { title: target.title }),
        noVersions: () => ({
            title: t("lib.addons.shared.noCompatibleBuild"),
            text: t("lib.addons.resourcePack.noBuild", { version: serverVersion() }),
        }),
        run: (target, versionId) => calls.selectResourcePack({ projectId: target.projectId, versionId }),
    },

    remove: {
        title: () => t("lib.addons.resourcePack.removeTitle"),
        action: t("common.remove"),
        busyAction: t("lib.addons.shared.removing"),
        errorTitle: () => t("lib.addons.resourcePack.removeFailed"),
        describe: (item) =>
            t("lib.addons.resourcePack.removeDescribe", { title: item.title }),
        run: () => calls.removeResourcePack().then(() => undefined),
    },
});
