import type { HostSupport } from "../../components/InstallNotices";
import type { DownloadedBytes } from "../../lib/ensureJava";
import type { ServerPage } from "../../lib/server";

/** A release as setup and Versions offer it. */
export interface OfferedRelease {
    version: string;
    /** the download's size in bytes */
    size: number;
    /** what the release picker says of it: "Vanilla dedicated server from terraria.org." */
    description: string;
}

/** One kind of server a game can be set up with: Terraria's vanilla and tModLoader. Most games have one. */
export interface DownloadSoftware<S extends string = string> {
    id: S;
    /** what its releases are called: "Factorio", "tModLoader" */
    name: string;
    /** what the software picker calls it, when there is a choice: "Vanilla" */
    label: string;
    /** what the software picker says of it */
    description: string;
    /** its logo in the software picker */
    icon?: string;
    /** newest first */
    releases: readonly OfferedRelease[];
}

/** What a game's server needs before its own download, such as a runtime, as a row of the install. */
export interface InstallPrerequisite {
    label: string;
    done: string;
    run(progress: (percent: number, bytes?: DownloadedBytes) => void): Promise<void>;
}

/** The software a server is made with, the release it has, and whether this computer runs each software. */
export interface DownloadStatus<S extends string = string> {
    software: S;
    installed: string | null;
    hosts: Record<S, HostSupport>;
}

/**
 * A game whose server Paperboard downloads from its publisher rather than
 * through Steam. Setup and Versions are the same for each such game; this is
 * what differs.
 */
export interface DownloadGame<S extends string = string> {
    name: string;
    software: readonly DownloadSoftware<S>[];
    /** what setup says of the download: where it comes from, and what happens next */
    about(software: S, size: string): string;
    /** what setup says over the software picker, when there is one */
    pickSoftware?: string;
    /** what an install keeps, as Versions says it: "Worlds, mods and options" */
    keeps: string;
    /** why to back up before another release, as Versions warns */
    backUp: string;
    status(server: ServerPage): Promise<DownloadStatus<S>>;
    /** what the release needs on the computer first; none when it needs nothing */
    prerequisite?(server: ServerPage, software: S, version: string): InstallPrerequisite | null;
    /** installs the release on the server, reporting the download as `installProgress` */
    install(server: ServerPage, software: S, version: string): Promise<unknown>;
}

export const softwareOf = <S extends string>(game: DownloadGame<S>, id: S): DownloadSoftware<S> => {
    const found = game.software.find((s) => s.id === id);
    if (!found) throw new Error(`${game.name} has no software ${id}`);
    return found;
};
