import { getProject, type ModrinthHit } from "../modrinth";
import { formatCount } from "./presentation";
import type { AddonHit, AddonProject, AddonSource } from "./kind";
import { t } from "../../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

// Modrinth as an add-on source: the catalog the Minecraft tabs search.

function formatDate(iso: string): string {
    const date = new Date(iso);
    if (!iso || Number.isNaN(date.getTime())) return t("common.unknown");
    return date.toLocaleDateString(currentLanguage(), { year: "numeric", month: "short", day: "numeric" });
}

export const modrinthHits = (hits: ModrinthHit[]): AddonHit[] =>
    hits.map((hit) => ({ ...hit, stat: t("lib.addons.sources.downloads", { count: formatCount(hit.downloads) }) }));

/** `path` is Modrinth's address segment for the type: modrinth.com/<path>/<slug> */
export function modrinthSource(path: string, browseUrl: string): AddonSource {
    return {
        name: "Modrinth",
        pictures: "modrinth",
        url: browseUrl,
        pageLabel: t("lib.addons.sources.openPage"),
        pageUrl: (target) => `https://modrinth.com/${path}/${target.slug}`,
        async project(target): Promise<AddonProject> {
            const project = await getProject(target.projectId);
            return {
                title: project.title,
                description: project.description,
                iconUrl: project.iconUrl,
                body: project.body,
                allowImages: true,
                // Modrinth pages are Markdown with HTML in it, which modrinth.com draws
                allowHtml: true,
                info: [
                    { label: t("lib.addons.info.downloads"), value: formatCount(project.downloads) },
                    { label: t("lib.addons.info.follows"), value: formatCount(project.follows) },
                    { label: t("lib.addons.info.lastUpdated"), value: formatDate(project.dateModified) },
                    { label: t("lib.addons.info.license"), value: project.license },
                    {
                        label: t("lib.addons.info.loaders"),
                        value: project.loaders.length ? project.loaders.map((l) => l.charAt(0).toUpperCase() + l.slice(1)).join(", ") : t("common.unknown"),
                    },
                ],
            };
        },
    };
}
