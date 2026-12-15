// A scene is one screen of Paperboard, named, that a script can take a
// screenshot of in any language and theme. A panel lists its own in
// shots/shots.ts (the app's are in apps/paperboard/shots/shots.ts), and
// may give a stand-in for its service beside them (shots/standIn.ts, see
// standIn.ts). A scene says how to get to its screen, as a person would
// click there; it never says what the screen's words are, since those
// change with the language. It finds what it clicks by what doesn't:
// attributes (a PaperList item's data-value) and the made-up data its
// stand-in shows (a bot's name).
import * as fs from "node:fs";
import * as path from "node:path";
import type { Page } from "testkit/chrome";
import { REPO_DIR } from "./repo";

export interface Size {
    width: number;
    height: number;
}

export interface Scene {
    /** what the screen shows, in a line; a store screenshot's is its alt text */
    about: string;
    /** the window, in CSS pixels; 1440×900 when left out */
    size?: Size;
    /** device pixels per CSS pixel; 1 when left out */
    scale?: number;
    /**
     * "app" (the default): the whole window, the shell around the panel.
     * "panel": the open panel's page alone, filling the window, as the store
     * shows a panel.
     */
    frame?: "app" | "panel";
    /** the panel's store screenshot this scene is, numbered as in its manifest (store/<n>-<theme>.png) */
    store?: number;
    /** runs after the group’s prepare on a stage shared only by this scene’s themes */
    prepare?: Shots["prepare"];
    /** gets the stage to the screen, or none for Home as the app loads; the shot is taken once what moves has come to rest */
    go?(scene: SceneContext): Promise<void>;
}

export interface StagePrep {
    /** the stage's PAPERBOARD_DIR, before Paperboard starts in it */
    dataDir: string;
    /** the HOME of everything the stage runs (shells, servers), empty until something writes in it */
    home: string;
}

/** another computer paired with the stage's own: a Paperboard server of its own, every panel installed, as a person's laptop or server would be */
export interface OtherComputer {
    /** what it is called among the computers */
    name: string;
    /** writes what it starts with, as Shots.prepare does on the stage's own computer */
    prepare?(computer: StagePrep): void | Promise<void>;
}

export interface Shots {
    /** the panel the scenes are of; left out for the app's own */
    panel?: string;
    /** writes what the stage starts with: files in its home, the panel's saved data */
    prepare?(stage: StagePrep): void | Promise<void>;
    /** panels whose made-up data these screens show too (a flow's bots): their prepare runs first */
    alongside?: string[];
    /** other computers paired with the stage's own, in the order they're paired */
    computers?: OtherComputer[];
    scenes: Record<string, Scene>;
}

/** A panel's (or the app's) scenes, for its shots/shots.ts to export as default. */
export function defineShots(shots: Shots): Shots {
    return shots;
}

/** One document of the stage's page: the shell's, or an open panel's. */
export interface Frame {
    /** clicks what `selector` finds, at its centre, as a mouse would */
    click(selector: string, options?: { button?: "left" | "right" }): Promise<void>;
    /**
     * clicks the innermost element showing exactly `text`, the last one when
     * there are several; `within` keeps to those inside what it finds (an
     * icon's "button", not the same icon on a block). Only for made-up data
     * (a bot's name, a file's) and icon names, never the app's own words:
     * those are in the scene's language.
     */
    clickText(text: string, options?: { within?: string }): Promise<void>;
    /** focuses what `selector` finds and types `text` into it; `enter` presses Enter after */
    type(selector: string, text: string, enter?: boolean): Promise<void>;
    /** types `text` into what has the focus, as a keyboard would, with no field to check (a terminal); "\n" presses Enter */
    keys(text: string): Promise<void>;
    /** presses a key: "Enter", "Escape", or a chord like "Control+Shift+F" */
    press(key: string): Promise<void>;
    /** resolves once `selector` finds something shown */
    waitFor(selector: string): Promise<void>;
    /** resolves once `check`, an expression over `doc`, is truthy (what waitFor can't say: a hidden radio checked) */
    until(check: string): Promise<void>;
    /** resolves once the document shows `text` (made-up data, as with clickText) */
    waitForText(text: string): Promise<void>;
    /** scrolls what `selector` finds to its top, its bottom, or `to` pixels down */
    scroll(selector: string, to: "top" | "bottom" | number): Promise<void>;
    /** evaluates `expression` with `doc` being this document; awaits a promise it returns */
    evaluate<T = unknown>(expression: string): Promise<T>;
}

export interface SceneContext {
    /** the language the scene is taken in (BCP 47) */
    locale: string;
    theme: "light" | "dark";
    /** the shell's own document */
    app: Frame;
    /** the stage's page, for what the helpers don't cover (DevTools calls, key presses) */
    page: Page;
    /** opens a panel ("local" is This Computer) and resolves with its page once the loading screen is gone; the scenes' own panel when left out */
    openPanel(panelId?: string, computerId?: string): Promise<Frame>;
    /** raises Home's widgets over the launcher and resolves once every widget has drawn itself */
    openHome(): Promise<void>;
    /** opens Settings at a section ("general", "computers", …) */
    openSettings(section?: string, computerId?: string): Promise<void>;
    /** opens the Panel Library, at a panel's page when it names one */
    openLibrary(panelId?: string): Promise<void>;
    /** waits `ms` for something that has no signal to wait on (a chart drawing itself in) */
    pause(ms: number): Promise<void>;
}

/** A scene, found: its full name ("botcreator/overview") and whose it is. */
export interface FoundScene {
    name: string;
    group: string;
    sceneName: string;
    shots: Shots;
    scene: Scene;
    /** the folder its shots.ts is in */
    shotsDir: string;
    /** the panel's folder, for its store screenshots; null for the app's */
    panelDir: string | null;
}

export const PANELS_DIR = path.join(REPO_DIR, "panels");
export const APP_SHOTS_DIR = path.join(REPO_DIR, "apps/paperboard/shots");

/** a group's name: the panel's id after its publisher ("botcreator"), or "app" */
export function groupName(panelId: string | undefined): string {
    if (!panelId) return "app";
    const parts = panelId.split(".");
    return parts[parts.length - 1]!;
}

/** a panel's shots, by its id: what its shots/shots.ts exports */
export async function panelShots(panelId: string): Promise<Shots> {
    const file = path.join(PANELS_DIR, panelId, "shots", "shots.ts");
    if (!fs.existsSync(file)) throw new Error(`${panelId} has no shots/shots.ts, so it has no made-up data to bring`);
    const shots = (await import(file)).default as Shots | undefined;
    if (!shots?.scenes) throw new Error(`${file} must export defineShots({...}) as its default`);
    return shots;
}

/** every scene in the repository, the app's first, then each panel's by name */
export async function findScenes(): Promise<FoundScene[]> {
    const sources: { dir: string; panelDir: string | null }[] = [];
    if (fs.existsSync(path.join(APP_SHOTS_DIR, "shots.ts"))) sources.push({ dir: APP_SHOTS_DIR, panelDir: null });
    for (const entry of fs.readdirSync(PANELS_DIR).sort()) {
        const dir = path.join(PANELS_DIR, entry, "shots");
        if (fs.existsSync(path.join(dir, "shots.ts"))) sources.push({ dir, panelDir: path.join(PANELS_DIR, entry) });
    }
    const found: FoundScene[] = [];
    for (const source of sources) {
        const shots = (await import(path.join(source.dir, "shots.ts"))).default as Shots | undefined;
        if (!shots?.scenes) throw new Error(`${path.join(source.dir, "shots.ts")} must export defineShots({...}) as its default`);
        const group = groupName(shots.panel);
        for (const [sceneName, scene] of Object.entries(shots.scenes)) {
            found.push({ name: `${group}/${sceneName}`, group, sceneName, shots, scene, shotsDir: source.dir, panelDir: source.panelDir });
        }
    }
    return found;
}

/** the scenes `patterns` name: "botcreator/overview", a whole group ("botcreator"), or "all" */
export function pickScenes(all: FoundScene[], patterns: string[]): FoundScene[] {
    const picked = new Set<FoundScene>();
    for (const pattern of patterns) {
        const matches = pattern === "all" ? all : all.filter((scene) => scene.name === pattern || scene.group === pattern);
        if (matches.length === 0) {
            throw new Error(`No scene is called "${pattern}". \`bun run shot --list\` lists them.`);
        }
        for (const match of matches) picked.add(match);
    }
    return [...picked];
}
