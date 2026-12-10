import type { DownloadGame } from "../download/types";
import { newestRelease } from "./catalog";

/** Factorio as setup and Versions offer it: the free headless server from factorio.com, which needs no account. */
export const factorioDownload: DownloadGame<"factorio"> = {
    name: "Factorio",
    software: [{
        id: "factorio",
        name: "Factorio",
        label: "Factorio",
        description: "The headless server from factorio.com.",
        // the service installs only the newest release, so it is the one offered
        releases: [{ version: newestRelease.version, size: newestRelease.size, description: "Headless server from factorio.com." }],
    }],
    about: (_software, size) => `Its free headless server is ${size} from factorio.com. Players join with their own copy of the game.`,
    keeps: "Worlds, mods and options",
    backUp: "A world saved by a newer Factorio can't be opened by an older one. Back up your worlds first.",
    status: async ({ calls }) => {
        const { host, installed } = await calls.factorioRelease();
        return { software: "factorio", installed, hosts: { factorio: host } };
    },
    install: ({ calls }) => calls.factorioInstall(),
};
