// Keeps this computer's panels what Paperboard's are: one added on another
// computer installs here, one removed there goes from here, its data kept,
// and every computer runs the same version of each, the newest any of them
// has. What it missed while it was off it does when it's back. A panel
// linked from a working tree is its developer's, and stays as it is.
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { semverGt } from "@mileniumhq/release";
import { ErrorCode } from "../core/protocol";
import { logger } from "../core/logger";
import { unrefTimer } from "../core/storage";
import type { PaperCraneEngine } from "../engine/index";
import type { Peers } from "./peers";

const BUSY_AGAIN_MS = 2_000;
// what a panel's processes hold back is looked at again this often
const HELD_AGAIN_MS = 5 * 60_000;
const FAILED_AGAIN_MS = 60_000;
const FAILED_AGAIN_MAX_MS = 60 * 60_000;

type Due = "install" | "update" | "remove";

interface Waiting {
    timer: ReturnType<typeof setTimeout>;
    /** why it failed; unset while only something else was at work on the panel */
    error?: string;
}

export interface PanelKeeperOptions {
    peers: Peers;
    engine: PaperCraneEngine;
    /** a panel is gone from here */
    onRemoved: (panelId: string) => void;
}

export class PanelKeeper {
    private running = false;
    private working: { panelId: string; done: Promise<void> } | null = null;
    private readonly waiting = new Map<string, Waiting>();
    /** how often in a row each failed */
    private readonly failed = new Map<string, number>();
    private offPanels: (() => void) | null = null;
    /** each panel's version here when its line was last looked at: only a version that changed here raises the line */
    private readonly seen = new Map<string, string>();
    /** panels a person is installing here (installHere): the keeper leaves them to that install */
    private readonly held = new Set<string>();

    constructor(private readonly options: PanelKeeperOptions) {}

    start(): void {
        this.running = true;
        // what runs here at start was already weighed against the line: a line lowered on purpose
        // while this computer was off isn't raised back
        const panels = this.options.peers.panels();
        for (const { id, version } of this.options.engine.installedPanels()) {
            if (panels.get(id)?.version) this.seen.set(id, version);
        }
        this.options.peers.on("change", this.match);
        // a panel installed or updated here may be newer than the others run
        this.offPanels = this.options.engine.onPanelsChanged(this.match);
        this.match();
    }

    stop(): void {
        this.running = false;
        this.options.peers.off("change", this.match);
        this.offPanels?.();
        this.offPanels = null;
        for (const { timer } of this.waiting.values()) clearTimeout(timer);
        this.waiting.clear();
    }

    /** The panels Paperboard has that this computer couldn't get or update, each with why. */
    failures(): { id: string; error: string }[] {
        const panels = this.options.peers.panels();
        return [...this.waiting].flatMap(([id, { error }]) => {
            const due = this.due(id, panels);
            return error !== undefined && (due === "install" || due === "update") ? [{ id, error }] : [];
        });
    }

    /** Once nothing is done here to the panel. */
    async settled(panelId: string): Promise<void> {
        while (this.working?.panelId === panelId) await this.working.done;
    }

    /**
     * A person installs a panel here (panel:install), the keeper keeping off it until it's on the
     * list: every computer gets it, or runs this release when it's newer. One
     * installed older on purpose (`downgraded`) sets what every computer runs to it, so this
     * computer doesn't update it back; the others keep what they have, since a daemon never
     * downgrades on its own, and don't raise it back, since nothing changed on them.
     */
    async installHere<T extends { version?: string }>(panelId: string, downgraded: boolean, install: () => Promise<T>): Promise<T> {
        await this.settled(panelId);
        this.held.add(panelId);
        try {
            const panel = await install();
            // on the line before the keeper looks again: a panel removed elsewhere and added
            // again here isn't taken for one to remove
            if (panel.version) {
                this.seen.set(panelId, panel.version);
                if (downgraded) this.options.peers.lowerPanel(panelId, panel.version);
            }
            this.options.peers.addPanel(panelId, panel.version);
            return panel;
        } finally {
            this.held.delete(panelId);
            this.match();
        }
    }

    // one at a time: a small computer isn't given every panel at once
    private readonly match = () => {
        this.raise(this.options.peers.panels());
        // read once, after what changed here is on the list: every panel is asked about
        const panels = this.options.peers.panels();
        for (const [panelId, { timer }] of this.waiting) {
            if (this.due(panelId, panels)) continue;
            clearTimeout(timer);
            this.waiting.delete(panelId);
            this.failed.delete(panelId);
        }
        if (!this.running || this.working) return;
        const next = [...panels.keys()].find((panelId) => !this.waiting.has(panelId) && this.due(panelId, panels));
        if (!next) return;
        // marked before it starts: a change it sets off before its first await finds it at work
        const working = { panelId: next, done: Promise.resolve() };
        this.working = working;
        working.done = this.work(next).finally(() => {
            this.working = null;
            this.match();
        });
    };

    // A panel that changed here to a version newer than the others run, or one whose line names no
    // version: they update to it. One that didn't change here leaves the line alone, so a line lowered
    // on purpose elsewhere isn't raised back. A version that went down here (an update rolled back)
    // never lowers it: only installHere knows a downgrade was meant.
    private raise(panels: Map<string, { version: string | null } | null>): void {
        for (const { id, version } of this.options.engine.installedPanels()) {
            const runs = panels.get(id);
            if (!runs || this.held.has(id)) continue;
            if (runs.version !== null && this.seen.get(id) === version) continue;
            this.seen.set(id, version);
            if (runs.version === null || semverGt(version, runs.version)) this.options.peers.raisePanel(id, version);
        }
    }

    private due(panelId: string, panels = this.options.peers.panels()): Due | null {
        if (this.held.has(panelId)) return null;
        const runs = panels.get(panelId);
        const place = this.options.engine.panelPlace(panelId);
        if (runs === null) return place === "installed" ? "remove" : null;
        if (runs === undefined || place === "linked") return null;
        if (place === null) return "install";
        if (runs.version === null) return null;
        let here: string | null;
        try {
            here = this.options.engine.installedPanelVersion(panelId);
        } catch (err) {
            // quiet: the panel list names a panel whose manifest can't be read
            logger.warn(`[peers] ${panelId}'s installed version can't be read:`, errorMessage(err));
            return null;
        }
        return here && semverGt(runs.version, here) ? "update" : null;
    }

    private async work(panelId: string): Promise<void> {
        const due = this.due(panelId);
        const runs = this.options.peers.panels().get(panelId)?.version ?? undefined;
        const times = this.failed.get(panelId) ?? 0;
        try {
            if (due === "install") await this.options.engine.installPanel(panelId, { atLeast: runs });
            else if (due === "update") {
                const outcome = await this.options.engine.updatePanel(panelId, { atLeast: runs });
                // what it runs keeps running: the update waits for it to stop
                if ("held" in outcome) {
                    logger.info(`[peers] ${panelId} updates to ${runs} once what it runs stops (${outcome.held.processes.join(", ")})`);
                    return this.wait(panelId, HELD_AGAIN_MS);
                }
            } else if (due === "remove") {
                await this.options.engine.uninstallPanel(panelId);
                this.options.onRemoved(panelId);
            }
            this.failed.delete(panelId);
        } catch (err) {
            // something else is at work on it (an update, a backup)
            if (errorCode(err) === ErrorCode.CONFLICT) return this.wait(panelId, BUSY_AGAIN_MS);
            this.failed.set(panelId, times + 1);
            const what = due === "install" ? "added" : due === "update" ? `updated to ${runs}` : "removed";
            logger.error(`[peers] ${panelId} couldn't be ${what}; trying again later:`, err);
            this.wait(panelId, Math.min(FAILED_AGAIN_MAX_MS, FAILED_AGAIN_MS * 2 ** times), errorMessage(err));
            this.options.engine.panelsChanged();
        }
    }

    private wait(panelId: string, ms: number, error?: string): void {
        if (!this.running) return;
        const timer = setTimeout(() => {
            this.waiting.delete(panelId);
            this.match();
        }, ms);
        unrefTimer(timer);
        this.waiting.set(panelId, { timer, error });
    }
}
