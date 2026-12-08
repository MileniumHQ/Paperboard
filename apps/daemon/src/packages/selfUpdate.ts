// A Paperboard Server on its own (the compiled papercrane) keeps itself up to
// date, whether or not a desktop app is ever open: when it starts and every
// few hours it installs Paperboard's newest release of itself, starting it
// through its service manager, and then the newest release of each of its
// panels this release runs. A panel updated here is updated on every paired
// computer (panelKeeper.ts). The desktop app's own server is the app, which
// updates itself (electron-updater).
import { semverGt } from "@mileniumhq/release";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { logger } from "../core/logger";
import { unrefTimer } from "../core/storage";
import { PAPERCRANE_VERSION } from "../system/discovery";
import type { PaperCraneEngine } from "../engine/index";
import { needsNewerPaperboard } from "../panels/panelNeeds";
import { confirmCraneUpdate, installCraneRelease } from "./craneUpdate";
import { hostPlatformKey, validSha256 } from "./packageChecksum";
import { fetchRegistryRecord } from "./registryRecord";

export const SELF_UPDATE_EVERY_MS = 6 * 60 * 60_000;

export interface SelfUpdaterOptions {
    engine: PaperCraneEngine;
    /** the running executable, which a release replaces */
    execPath: string;
    /** asked once a release is in place: stops this daemon for its service manager to start the new one, false when nothing would */
    restart: () => Promise<boolean>;
}

/** Whether this process is the compiled papercrane (not Electron, not a source checkout run by bun). */
export function isCompiledCrane(): boolean {
    if ((process.versions as { electron?: string }).electron) return false;
    const main = (globalThis as { Bun?: { main?: string } }).Bun?.main ?? "";
    return main.startsWith("/$bunfs/") || /^[A-Za-z]:[\\/]~BUN[\\/]/.test(main);
}

export class SelfUpdater {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running: Promise<void> | null = null;
    private stopped = false;

    constructor(private readonly options: SelfUpdaterOptions) {}

    start(): void {
        this.stopped = false;
        void this.check();
    }

    stop(): void {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }

    /** Looks for updates now; one look at a time. */
    check(): Promise<void> {
        this.running ??= this.look().finally(() => {
            this.running = null;
            if (this.stopped) return;
            this.timer = setTimeout(() => void this.check(), SELF_UPDATE_EVERY_MS);
            unrefTimer(this.timer);
        });
        return this.running;
    }

    private async look(): Promise<void> {
        // each failure is this server's log: a server on its own has nobody
        // else to tell, and it looks again in a few hours
        try {
            if (await this.updateSelf()) return;
        } catch (err) {
            logger.error(`[updates] Paperboard Server couldn't update itself; it tries again later: ${errorMessage(err)}`); // quiet: logged on a headless server, retried on the next look
        }
        try {
            await this.updatePanels();
        } catch (err) {
            logger.error(`[updates] this computer's panels couldn't be looked at for updates; it tries again later: ${errorMessage(err)}`); // quiet: logged on a headless server, retried on the next look
        }
    }

    // true once it stops to start the new release
    private async updateSelf(): Promise<boolean> {
        // a running executable can't be replaced on Windows: setting the computer up again over SSH updates it
        if (process.platform === "win32") return false;
        // the release this runs started: the one it replaced is let go, so the next can come
        await confirmCraneUpdate(this.options.execPath, PAPERCRANE_VERSION);
        const { url, key } = this.options.engine.releaseSource();
        const target = hostPlatformKey();
        const index = await fetchRegistryRecord(`${url}/paperdl/crane/index.json`);
        const entry = (index as Record<string, any> | null)?.[target];
        if (typeof entry?.version !== "string" || !semverGt(entry.version, PAPERCRANE_VERSION)) return false;
        if (!validSha256(entry.sha256)) throw new Error(`the ${entry.version} release names no checksum`);
        const downloadUrl = typeof entry.downloadUrl === "string" ? entry.downloadUrl : `${url}/paperdl/crane/${target}/download`;
        logger.info(`[updates] installing Paperboard Server ${entry.version} (this is ${PAPERCRANE_VERSION})`);
        await installCraneRelease({ downloadUrl, version: entry.version, sha256: entry.sha256, signature: entry.signature, execPath: this.options.execPath, releaseKey: key });
        if (await this.options.restart()) return true;
        logger.warn(`[updates] Paperboard Server ${entry.version} is in place and runs from this server's next start`);
        return false;
    }

    private async updatePanels(): Promise<void> {
        const { url } = this.options.engine.releaseSource();
        for (const { id, version } of this.options.engine.installedPanels()) {
            if (this.stopped) return;
            try {
                const record = await fetchRegistryRecord(`${url}/panel/${encodeURIComponent(id)}.json`) as Record<string, any>;
                if (record?.id !== id || typeof record.version !== "string" || !semverGt(record.version, version)) continue;
                // it comes once this server's own update has
                const tooNew = needsNewerPaperboard({ ...(record.manifest ?? {}), id, name: record.name, version: record.version });
                if (tooNew) {
                    logger.info(`[updates] ${tooNew}`);
                    continue;
                }
                const outcome = await this.options.engine.updatePanel(id, { version: record.version, sha256: record.sha256 });
                if ("held" in outcome) logger.info(`[updates] ${id} updates to ${record.version} once what it runs stops`);
                else logger.info(`[updates] ${id} is updated to ${record.version}`);
            } catch (err) {
                logger.error(`[updates] ${id} couldn't be updated; it tries again later: ${errorMessage(err)}`); // quiet: logged on a headless server, retried on the next look
            }
        }
    }
}
