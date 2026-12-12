import type { ServerPage } from "../server";
import { searchProjects } from "../modrinth";
import { versionLabel } from "./presentation";
import type { DatapackListing } from "../../service/datapacks";
import { discardUpload, listAdded, pickFiles, pickFolder, type UploadOutcome } from "./upload";
import { modrinthHits, modrinthSource } from "./sources";
import type { AddonKind, AddonListing, InstalledAddon } from "./kind";
import { t } from "../../lang";

// Datapacks: the active world's datapacks/ folder, plus Modrinth's datapack
// builds for this Minecraft version. Modrinth search runs in the page like
// the Mods tab's; the service lists, installs and removes.

export function installedDatapacks(listing: DatapackListing): InstalledAddon[] {
    return listing.packs.map((pack) => ({
        id: pack.name,
        title: pack.record?.title ?? pack.name.replace(/\.zip$/i, ""),
        subtitle: pack.name,
        iconUrl: pack.record?.iconUrl,
        badge: pack.uploaded
            ? { label: t("lib.addons.shared.uploaded"), variant: "monochrome" }
            : pack.kind === "folder"
              ? { label: t("lib.addons.datapacks.folder"), variant: "monochrome" }
              : { label: t("lib.addons.shared.installed"), variant: "success" },
        footer: pack.record?.version ? versionLabel(pack.record.version) : pack.uploaded ? t("lib.addons.shared.uploadedByYou") : t("lib.addons.datapacks.addedByHand"),
        project: pack.record ? { projectId: pack.record.projectId, slug: pack.record.slug } : undefined,
        version: pack.record?.version,
        uploaded: pack.uploaded === true,
    }));
}

export const datapacksKind = ({ calls, files, serverStatus, serverVersion }: ServerPage): AddonKind<DatapackListing> => ({
    title: t("lib.addons.datapacks.title"),
    icon: "dataset",
    glyph: "dataset",
    noun: t("lib.addons.datapacks.noun"),
    nouns: t("lib.addons.datapacks.nouns"),
    source: modrinthSource("datapack", "https://modrinth.com/datapacks"),
    searchScope: () => t("lib.addons.datapacks.searchScope", { version: serverVersion() }),
    emptySearch: () => t("lib.addons.datapacks.emptySearch", { version: serverVersion() }),
    installedTitle: t("lib.addons.datapacks.installedTitle"),
    resultBadge: t("lib.addons.shared.installed"),
    watch: serverVersion,

    async list(): Promise<AddonListing<DatapackListing>> {
        const listing = await calls.listDatapacks();
        return {
            items: installedDatapacks(listing),
            note: listing.truncated ? t("lib.addons.datapacks.truncated", { count: listing.packs.length }) : undefined,
            meta: listing,
        };
    },
    listFailureTitle: () => t("lib.addons.datapacks.listFailed"),

    async search(query, signal) {
        const mcVersion = serverVersion();
        if (!mcVersion) throw new Error(t("lib.addons.datapacks.chooseVersion"));
        return modrinthHits(await searchProjects({ query, signal, facets: [["project_type:datapack"], [`versions:${mcVersion}`]] }));
    },
    async versions(projectId) {
        return (await calls.listDatapackVersions({ projectId })).map((v) => ({ id: v.id, label: v.versionNumber || v.name }));
    },

    itemClick: "remove",

    upload: {
        sources: [pickFiles(files, t("lib.addons.datapacks.uploadZips"), t("lib.addons.datapacks.zipFiles"), ["zip"]), pickFolder(files, t("lib.addons.datapacks.uploadFolder"))],
        failureTitle: t("lib.addons.datapacks.uploadFailed"),
        commit: (stage) => calls.uploadDatapacks({ stage }),
        discard: discardUpload(calls),
        describe: (result) => ({
            title: t("lib.addons.shared.added"),
            message: t("lib.addons.datapacks.addedMessage", { names: listAdded((result as UploadOutcome).added) }),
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
            text: t("lib.addons.datapacks.noBuild", { version: serverVersion() }),
        }),
        run: (target, versionId) => calls.installDatapack({ projectId: target.projectId, versionId }),
    },

    remove: {
        title: () => t("lib.addons.datapacks.removeTitle"),
        action: t("common.remove"),
        busyAction: t("lib.addons.shared.removing"),
        errorTitle: (item) => t("lib.addons.shared.removeFailed", { title: item.title }),
        describe: (item, listing) =>
            serverStatus() === "online"
                ? t("lib.addons.datapacks.removeDescribeOnline", { title: item.title, world: listing?.meta.world ?? "" })
                : t("lib.addons.datapacks.removeDescribe", { title: item.title, world: listing?.meta.world ?? "" }),
        run: (item) => calls.removeDatapack({ name: item.id }).then(() => undefined),
    },
});
