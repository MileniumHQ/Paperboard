import { isSupportedMcVersion } from "../../../lib/versionProfile";
import { endpoint } from "../../../lib/endpoints";
import { fetchJson } from "../../../software/http";
import type { SoftwareProvider, VersionItem } from "../../../software/types";
import { t } from "../../../lang";

/** Fabric's meta service's version lists. */
const fabricVersions = async () => `${await endpoint("fabric")}/versions`;
const FABRIC_INSTALLER_VERSION = "1.1.2";

/** The pinned loader when Fabric lists it for this Minecraft version, else the newest. */
export function pickFabricLoader(loaders: readonly (string | undefined)[], pinned?: string): string | null {
    if (pinned !== undefined) return loaders.includes(pinned) ? pinned : null;
    return loaders.find((loader): loader is string => Boolean(loader)) ?? null;
}

export const fabricProvider: SoftwareProvider = {
    id: "fabric",

    async listVersions(): Promise<VersionItem[]> {
        const data = await fetchJson<{ version: string; stable?: boolean }[]>(`${await fabricVersions()}/game`);
        return (data || []).map((v) => ({
            id: v.version,
            type: v.stable ? "release" : "snapshot",
            installable: isSupportedMcVersion(v.version),
        }));
    },

    // known limitation: Fabric publishes no checksums for the server
    // launcher jar. the fabric endpoint's host (meta.fabricmc.net unless
    // changed in Settings) + pinned installer version are the trust anchor.
    // if upstream ever publishes hashes for this API, pin them here the way
    // vanilla/Paper do.
    async resolveBuild(mcVersion, pinned) {
        const versions = await fabricVersions();
        const loaders = await fetchJson<{ loader?: { version?: string } }[]>(
            `${versions}/loader/${encodeURIComponent(mcVersion)}`,
        );
        const loader = pickFabricLoader(loaders.map((item) => item.loader?.version), pinned);
        if (!loader) {
            throw new Error(
                pinned !== undefined
                    ? t("games.minecraft.providers.fabricNotPublished", { pinned, version: mcVersion })
                    : t("games.minecraft.providers.fabricNoLoader", { version: mcVersion }),
            );
        }
        return {
            build: loader,
            artifact: {
                url: `${versions}/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loader)}/${FABRIC_INSTALLER_VERSION}/server/jar`,
            },
        };
    },

    install: { type: "jar" },
};
