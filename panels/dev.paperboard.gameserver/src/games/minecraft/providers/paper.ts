import { isSupportedMcVersion } from "../../../lib/versionProfile";
import { endpoint } from "../../../lib/endpoints";
import { fetchJson } from "../../../software/http";
import type { SoftwareProvider, VersionItem } from "../../../software/types";
import { t } from "../../../lang";

/** Paper's project on PaperMC's downloads service. */
const paperApi = async () => `${await endpoint("papermc")}/projects/paper`;

async function getPaperVersions(): Promise<string[]> {
    const data = await fetchJson<{ versions?: Record<string, string[]> }>(await paperApi());
    return Object.values(data.versions ?? {}).flat();
}

export const paperProvider: SoftwareProvider = {
    id: "paper",

    async listVersions(): Promise<VersionItem[]> {
        const versions = await getPaperVersions();
        return versions.map((v) => ({
            id: v,
            type: v.includes("pre") || v.includes("rc") ? "snapshot" : "release",
            installable: isSupportedMcVersion(v),
        }));
    },

    async resolveBuild(mcVersion, pinned) {
        if (pinned !== undefined) throw new Error(t("games.minecraft.providers.paperNoPin"));
        const api = await paperApi();
        const builds = await fetchJson<{ builds?: number[] }>(
            `${api}/versions/${encodeURIComponent(mcVersion)}`,
        );
        const build = builds.builds?.[0];
        if (!build) throw new Error(t("games.minecraft.providers.paperNoBuilds", { version: mcVersion }));

        const data = await fetchJson<{
            downloads?: Record<string, { url?: string; checksums?: { sha256?: string } }>;
        }>(`${api}/versions/${encodeURIComponent(mcVersion)}/builds/${build}`);
        const server = data.downloads?.["server:default"];
        if (!server?.url) throw new Error(t("games.minecraft.providers.paperNoDownload", { version: mcVersion, build: String(build) }));
        // Paper's sha256 is the trust anchor; a build without one is refused
        const sha256 = server.checksums?.sha256;
        if (typeof sha256 !== "string" || !sha256) {
            throw new Error(
                t("games.minecraft.providers.paperNoHash", { version: mcVersion, build: String(build) }),
            );
        }
        return { build: String(build), artifact: { url: server.url, sha256 } };
    },

    install: { type: "jar" },
};
