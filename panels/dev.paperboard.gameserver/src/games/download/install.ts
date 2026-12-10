import fs from "node:fs/promises";
import path from "node:path";
import type { Server } from "../../service/server";
import { PANEL_ID } from "../../service/contract";
import { activateRelease } from "../releaseSwap";

/** How one game's release is fetched and unpacked; installDownload does the rest. */
export interface DownloadInstall {
    /** the game's id: its download and staging are `.<id>-download<extension>` and `.<id>-install` in the server folder */
    id: string;
    /** what errors call it: "Factorio" */
    name: string;
    url: string;
    sha256: string;
    /** the archive's extension, with its dot: ".zip" */
    extension: string;
    /** the folder the release ends up in */
    target: string;
    /** unpacks the downloaded archive into `staging`, an empty folder, checking it as it goes */
    unpack(archive: string, staging: string): Promise<void>;
    /** what the install records beside the release, in `staging` before the swap */
    record: { file: string; data: unknown };
}

/**
 * Downloads a pinned release, unpacks it into a staging folder and swaps it
 * in for the one installed, so a failed install leaves the old one. The
 * download reports its progress as `installProgress`, and unpacking is the
 * "installing" stage. The download and the staging folder are always gone
 * after. A `signal` that aborts stops the download, and the old install stays.
 */
export async function installDownload(ctx: Server, install: DownloadInstall, signal?: AbortSignal): Promise<void> {
    const root = await ctx.root();
    const archive = `.${install.id}-download${install.extension}`;
    const staging = path.join(root, `.${install.id}-install`);
    ctx.setState({ installProgress: { stage: "downloading", percent: 0 } });
    let lastProgress = -1;
    let lastStage = "";
    try {
        await ctx.files.download({
            appId: PANEL_ID, targetPath: archive, url: install.url, sha256: install.sha256, signal,
            onProgress: (p) => {
                const percent = Math.floor(p.percent);
                if (percent === lastProgress && p.stage === lastStage) return;
                lastProgress = percent;
                lastStage = p.stage;
                const bytes = p.bytesLoaded !== undefined && p.bytesTotal ? { bytes: { done: p.bytesLoaded, total: p.bytesTotal } } : {};
                ctx.setState({ installProgress: { stage: p.stage === "starting" ? "downloading" : p.stage, percent, ...bytes } });
            },
        });
        ctx.setState({ installProgress: { stage: "installing", percent: 0 } });
        await fs.rm(staging, { recursive: true, force: true });
        await fs.mkdir(staging, { recursive: true });
        await install.unpack(path.join(root, archive), staging);
        await fs.writeFile(path.join(staging, install.record.file), JSON.stringify(install.record.data, null, 2));
        await fs.mkdir(path.dirname(install.target), { recursive: true });
        await activateRelease(staging, install.target, install.name);
        ctx.setState({ installProgress: { stage: "completed", percent: 100 } });
    } catch (err) {
        ctx.setState({ installProgress: { stage: "error", percent: 0 } });
        throw err;
    } finally {
        await fs.rm(path.join(root, archive), { force: true });
        await fs.rm(staging, { recursive: true, force: true });
    }
}
