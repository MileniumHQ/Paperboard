import type { DownloadGame } from "../download/types";
import { newestRelease } from "./catalog";
import { t } from "../../lang";

/** Factorio as setup and Versions offer it: the free headless server from factorio.com, which needs no account. */
export const factorioDownload: DownloadGame<"factorio"> = {
    name: "Factorio",
    get software() {
        return [{
            id: "factorio" as const,
            name: "Factorio",
            label: "Factorio",
            description: t("games.factorio.download.description"),
            // the service installs only the newest release, so it is the one offered
            releases: [{ version: newestRelease.version, description: t("games.factorio.download.releaseDescription") }],
        }];
    },
    get keeps() { return t("games.factorio.download.keeps"); },
    get backUp() { return t("games.factorio.download.backUp"); },
    status: async ({ calls }) => {
        const { host, installed } = await calls.factorioRelease();
        return { software: "factorio", installed, hosts: { factorio: host } };
    },
    install: ({ calls }) => calls.factorioInstall(),
};
