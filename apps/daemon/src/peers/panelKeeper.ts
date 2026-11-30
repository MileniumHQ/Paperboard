// Keeps this computer's panels what Paperboard's are: one added on another
// computer installs here, and one removed there goes from here, its data
// kept. What it missed while it was off it does when it's back. A panel
// linked from a working tree is its developer's, and stays as it is.
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { ErrorCode } from "../core/protocol";
import { logger } from "../core/logger";
import { unrefTimer } from "../core/storage";
import type { PaperCraneEngine } from "../engine/index";
import type { Peers } from "./peers";

const BUSY_AGAIN_MS = 2_000;
const FAILED_AGAIN_MS = 60_000;
const FAILED_AGAIN_MAX_MS = 60 * 60_000;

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

    constructor(private readonly options: PanelKeeperOptions) {}

    start(): void {
        this.running = true;
        this.options.peers.on("change", this.match);
        this.match();
    }

    stop(): void {
        this.running = false;
        this.options.peers.off("change", this.match);
        for (const { timer } of this.waiting.values()) clearTimeout(timer);
        this.waiting.clear();
    }

    /** The panels Paperboard has and this computer couldn't get, each with why. */
    failures(): { id: string; error: string }[] {
        const panels = this.options.peers.panels();
        return [...this.waiting].flatMap(([id, { error }]) => (error !== undefined && this.due(id, panels) === "install" ? [{ id, error }] : []));
    }

    /** Once nothing is done here to the panel. */
    async settled(panelId: string): Promise<void> {
        while (this.working?.panelId === panelId) await this.working.done;
    }

    // one at a time: a small computer isn't given every panel at once
    private readonly match = () => {
        // read once: every panel is asked about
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
        const done = this.work(next).finally(() => {
            this.working = null;
            this.match();
        });
        this.working = { panelId: next, done };
    };

    private due(panelId: string, panels = this.options.peers.panels()): "install" | "remove" | null {
        const has = panels.get(panelId);
        const place = this.options.engine.panelPlace(panelId);
        if (has === true && place === null) return "install";
        return has === false && place === "installed" ? "remove" : null;
    }

    private async work(panelId: string): Promise<void> {
        const due = this.due(panelId);
        const times = this.failed.get(panelId) ?? 0;
        try {
            if (due === "install") await this.options.engine.installPanel(panelId);
            else if (due === "remove") {
                await this.options.engine.uninstallPanel(panelId);
                this.options.onRemoved(panelId);
            }
            this.failed.delete(panelId);
        } catch (err) {
            // something else is at work on it (an update, a backup)
            if (errorCode(err) === ErrorCode.CONFLICT) return this.wait(panelId, BUSY_AGAIN_MS);
            this.failed.set(panelId, times + 1);
            logger.error(`[peers] ${panelId} couldn't be ${due === "install" ? "added" : "removed"}; trying again later:`, err);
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
