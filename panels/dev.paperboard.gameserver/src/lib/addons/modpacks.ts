import { minecraftSoftware } from "../../games/minecraft/index";
import type { ServerPage } from "../server";
import { searchProjects } from "../modrinth";
import { SOFTWARE } from "../../software/catalog";
import { versionLabel } from "./presentation";
import { MODPACK_LOADER, type ModpackRecord } from "../../core/modpack";
import { discardUpload, pickModpackFile } from "./upload";
import { modrinthHits, modrinthSource } from "./sources";
import type { AddonKind, AddonListing, InstalledAddon } from "./kind";
import { t } from "../../lang";

// Modpacks: one Modrinth pack for the server's loader. Installing replaces
// the mod set and may switch the Minecraft version and loader build; the
// service does all of it (service/modpacks.ts). Modrinth search runs in the
// page like the Mods tab's.

export const loaderName = (software: string) => SOFTWARE[minecraftSoftware(software)].name;

export function installedModpack(pack: ModpackRecord, loader: string): InstalledAddon {
    return {
        id: "modpack",
        title: pack.title,
        subtitle: t("lib.addons.modpacks.subtitle", { mcVersion: pack.mcVersion, loader, loaderVersion: pack.loaderVersion }),
        iconUrl: pack.iconUrl,
        badge: pack.uploaded ? { label: t("lib.addons.shared.uploaded"), variant: "monochrome" } : { label: versionLabel(pack.versionNumber), variant: "success" },
        footer: t("lib.addons.modpacks.footer", { version: versionLabel(pack.versionNumber), count: pack.files.length }),
        project: pack.projectId && pack.slug ? { projectId: pack.projectId, slug: pack.slug } : undefined,
        uploaded: pack.uploaded === true,
        version: pack.versionNumber,
    };
}

export function modpacksKind({ calls, files, serverSoftware, serverStatus, serverVersion }: ServerPage): AddonKind<ModpackRecord | null> {
    const loader = () => loaderName(serverSoftware());
    const offline = () => serverStatus() === "offline";
    return {
    title: t("lib.addons.modpacks.title"),
    icon: "package_2",
    glyph: "package_2",
    noun: t("lib.addons.modpacks.noun"),
    nouns: t("lib.addons.modpacks.nouns"),
    source: modrinthSource("modpack", "https://modrinth.com/modpacks"),
    searchScope: () => t("lib.addons.modpacks.searchScope", { loader: loader() }),
    emptySearch: () => t("lib.addons.modpacks.emptySearch", { loader: loader() }),
    installedTitle: t("lib.addons.modpacks.installedTitle"),
    resultBadge: t("lib.addons.shared.installed"),
    watch: serverSoftware,

    async list(): Promise<AddonListing<ModpackRecord | null>> {
        const { modpack } = await calls.readModpack();
        return { items: modpack ? [installedModpack(modpack, loader())] : [], meta: modpack };
    },
    listFailureTitle: () => t("lib.addons.modpacks.listFailed"),
    recover: {
        label: t("lib.addons.modpacks.forget"),
        errorTitle: t("lib.addons.modpacks.forgetFailed"),
        disabled: () => !offline(),
        run: () => calls.removeModpack().then(() => undefined),
    },

    async search(query, signal) {
        const pack = MODPACK_LOADER[minecraftSoftware(serverSoftware())];
        if (!pack) return [];
        const hits = await searchProjects({
            query,
            signal,
            facets: [["project_type:modpack"], [`categories:${pack.modrinth}`], ["server_side:required", "server_side:optional"]],
            // the facet lets a few client-only packs through; they install nothing on a server
            keep: (hit) => hit.server_side !== "unsupported",
        });
        return modrinthHits(hits);
    },
    async versions(projectId) {
        return (await calls.listModpackVersions({ projectId })).map((v) => ({
            id: v.id,
            label: t("lib.addons.modpacks.versionLabel", { version: v.versionNumber || v.name, gameVersions: v.gameVersions.join(", ") }),
            gameVersions: v.gameVersions,
        }));
    },
    // the newest for this Minecraft version, so a pick does not move the
    // server unasked; else the newest there is
    pickVersion: (versions) => versions.find((v) => v.gameVersions?.includes(serverVersion())) ?? versions[0],

    itemClick: "none",
    upload: {
        sources: [pickModpackFile(files, t("lib.addons.modpacks.uploadPack"))],
        failureTitle: t("lib.addons.modpacks.uploadFailed"),
        confirm: {
            title: t("lib.addons.modpacks.confirmTitle"),
            text: t("lib.addons.modpacks.confirmText"),
            action: t("common.install"),
        },
        disabled: () => !offline(),
        // reading, downloading and placing a pack runs for minutes: the contract waits it out
        commit: (stage) => calls.uploadModpack({ stage }),
        discard: discardUpload(calls),
        // the tab shows the install's outcome like any other install
        describe: () => null,
    },
    itemActions: [
        { label: t("lib.addons.modpacks.changeVersion"), icon: "update", does: "install", disabled: () => !offline() },
        { label: t("common.remove"), icon: "delete", does: "remove", variant: "danger", disabled: () => !offline() },
    ],

    install: {
        title: (target) => t("lib.addons.shared.installTitle", { title: target.title }),
        action: t("common.install"),
        busyAction: t("lib.addons.shared.installing"),
        icon: "download",
        errorTitle: (target) => t("lib.addons.shared.installFailed", { title: target.title }),
        noVersions: () => ({ title: t("lib.addons.modpacks.noVersionTitle"), text: t("lib.addons.modpacks.noVersion", { loader: loader() }) }),
        disabled: () => !offline(),
        // downloading and placing a pack runs for minutes: the contract waits it out (progress arrives through state)
        run: (target, versionId) => calls.installModpack({ projectId: target.projectId, versionId }),
    },

    remove: {
        title: () => t("lib.addons.modpacks.removeTitle"),
        action: t("common.remove"),
        busyAction: t("lib.addons.shared.removing"),
        errorTitle: (item) => t("lib.addons.shared.removeFailed", { title: item.title }),
        describe: (item, listing) =>
            t("lib.addons.modpacks.removeDescribe", {
                count: listing?.meta?.files.length ?? 0,
                title: item.title,
                loader: loader(),
                loaderVersion: listing?.meta?.loaderVersion ?? "",
            }),
        disabled: () => !offline(),
        run: () => calls.removeModpack().then(() => undefined),
    },
};
}
