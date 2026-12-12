// One project's flows on the editor's canvas: the blocks they're drawn
// with, defined from the registry of the project's computer, and of each
// other computer whose blocks the canvas holds or the Library shows, and
// from the schemas they were saved with while a panel is away; loading them,
// and saving each edit. Refreshes of the blocks run one at a time, in the
// order they were asked for, so an older registry answer never lands over a
// newer one.
import { createSignal } from "solid-js";
import * as Blockly from "blockly";
import { createLatest, dismissToast, showError } from "@mileniumhq/paperui";
import { onComputer, panelsApi, type BlockInfo, type BlockProjectInfo, type PanelItem, errorMessage } from "@mileniumhq/paperapi";
import { BUILTIN_BLOCKS, choicesSources, fromComputer, registryDefinitions, type Definitions } from "./lib/blockDefs";
import { refreshChoices } from "./lib/choicesField";
import { assignPanelStyles, blockFill } from "./lib/blockStyles";
import { setResultBlocks, sourceOf } from "./lib/results";
import { onItsComputer, panelOn, parseRegistryBlockType, splitPanel } from "./lib/names";
import { appendWorkspace } from "./lib/appendWorkspace";
import { uiGap } from "./lib/libraryFlyout";
import type { SavedWorkspace } from "./lib/interpreter";
import { MAX_PREVIEW_BLOCKS, MAX_PREVIEW_PATH, type CanvasPreview, type SavedFlows } from "./panel";
import type { blocksOn, Notice } from "./bridge";

type Json = Record<string, unknown>;
type Schemas = SavedFlows["schemas"];

/** the toast a failed save leaves, closed by the next save that works */
export const NOT_SAVED = "Couldn't save your changes";
const SAVE_DELAY_MS = 400;

/** What the registry offers, as the Library shows it. */
export interface Registry {
    panels: PanelItem[];
    projects: BlockProjectInfo[];
    sections: Definitions["sections"];
}

/** What a computer's registry offers, and the panels there. */
interface RegistryRead {
    entries: BlockInfo[];
    panels: PanelItem[];
    projects: BlockProjectInfo[];
}

/** Another computer's registry as last read: what it offers, why it couldn't be read, or that it isn't paired. */
type OtherRead = { read: RegistryRead } | { failed: string } | { unpaired: true };

/** Replaces block definitions, so a registry change redefines them without a warning per block. */
export function define(blocks: Json[]): void {
    for (const block of blocks) delete Blockly.Blocks[block.type as string];
    Blockly.common.defineBlocksWithJsonArray(blocks);
}

/** An outline's numbers to a tenth of a pixel: finer than a card's miniature can show. */
const roundOutline = (path: string) => path.replace(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi, (n) => String(Math.round(Number(n) * 10) / 10));

/** The canvas in miniature, for the project's card: each block's outline where it sits, in its colour. */
function canvasPreview(workspace: Blockly.WorkspaceSvg): CanvasPreview | null {
    // Blockly draws a change on the next frame: a block just dropped into another is drawn in place first
    Blockly.renderManagement.triggerQueuedRenders(workspace);
    const stacks = workspace.getTopBlocks(false).map((block) => block.getBoundingRectangle());
    if (!stacks.length) return null;
    const left = Math.min(...stacks.map((r) => r.left));
    const top = Math.min(...stacks.map((r) => r.top));
    const right = Math.max(...stacks.map((r) => r.right));
    const bottom = Math.max(...stacks.map((r) => r.bottom));
    // each stack's blocks in order, a block before what it holds: what it holds is drawn over it, as on the canvas
    const blocks = workspace
        .getAllBlocks(true)
        .filter((block) => !block.isInsertionMarker())
        .map((block) => {
            const at = block.getRelativeToSurfaceXY();
            return { x: at.x, y: at.y, path: roundOutline(block.pathObject.svgPath.getAttribute("d") ?? ""), fill: blockFill(block) };
        })
        // a block too intricate to keep in miniature is left out of it, as are the blocks past the most a card draws
        .filter((block) => block.path.length <= MAX_PREVIEW_PATH)
        .slice(0, MAX_PREVIEW_BLOCKS);
    return { bounds: { x: left, y: top, w: right - left, h: bottom - top }, blocks };
}

export function createEditorFlows(options: {
    project: string;
    /** the project's computer, and its service there */
    computer: string;
    service: ReturnType<typeof blocksOn>;
    /** whether a computer is the one this page runs on */
    isThis: (computer: string) => boolean;
    /** whether a computer is paired with this one: one that isn't is never dialed */
    isPaired: (computer: string) => boolean;
    /** a paired computer's name, as its blocks say it */
    computerName: (computer: string) => string;
    /** the computer whose blocks the Library shows: the project's, or another */
    shownComputer: () => string;
    workspace: () => Blockly.WorkspaceSvg | undefined;
    /** what the registry offers now, each time the blocks are defined again */
    onRegistry: (registry: Registry) => void;
    onNotice: (notice: Notice) => void;
    /** the flows are on the canvas */
    onLoaded: () => void;
    /** where opened flows start, in pixels from the top-left of the canvas that shows: clear of what floats over it */
    start: () => { left: number; top: number };
    /** the project has no miniature (a template's, or a block's, or one dropped as broken): its card gets one once its flows are drawn */
    needsPreview: () => boolean;
}) {
    const service = options.service.calls;
    // this editor's name on its saves: another's are shown on the canvas
    const editor = crypto.randomUUID();
    const fail = (title: string) => (err: unknown) => options.onNotice({ kind: "failed", title, text: errorMessage(err) });
    // flows as this project holds them: a block that names the project's computer (made on another, then restored
    // or imported here) is one of its own, as the service runs it
    const ownFlows = (flows: SavedFlows): SavedFlows => onItsComputer(flows, options.computer);
    const canvas = () => {
        const workspace = options.workspace();
        if (!workspace) throw new Error("The canvas isn't drawn yet");
        return workspace;
    };
    // the schemas of the blocks on the canvas, as last seen: saved with the flows
    let schemas: Schemas = {};
    // the other schemas each block needs saved beside its own
    let uses: Definitions["uses"] = {};
    let live = new Set<string>();
    // each other computer whose blocks are defined: what its registry said last, why it couldn't be
    // read, or that it isn't paired; one being read for the first time isn't here yet
    const others = new Map<string, OtherRead>();
    // the computers being read, the newest read of each (an older answer is dropped), and each one's
    // registry, heard for its changes
    const reading = new Set<string>();
    const reads = new Map<string, number>();
    const watching = new Map<string, () => void>();
    // the canvas shows the project's flows: until then, and after a load that failed, it holds nothing to save
    const [loaded, setLoaded] = createSignal(false);
    const [loadError, setLoadError] = createSignal<string | null>(null);
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    // an edit the service doesn't hold yet: from the edit until a save made after it lands
    const [unsaved, setUnsaved] = createSignal(false);
    let edits = 0;
    // the editor has gone: a load that answers now has no canvas to show it on
    let closed = false;
    // the save in flight, so leaving waits for it
    let saving: Promise<void> = Promise.resolve();
    let sending: Promise<void> | null = null;
    // the refresh of the blocks in flight, which the next one waits for
    let refreshing: Promise<void> = Promise.resolve();
    // the canvas as the service holds it (once the saves sent have landed), or null when
    // that isn't known: Blockly reports a load, a theme or a warning as a change too, and a
    // change that leaves the canvas as it is stored is not an edit, so it saves nothing
    let stored: string | null = null;

    /** What a computer's registry offers, and the panels there. */
    async function readRegistry(computer: string): Promise<RegistryRead> {
        const { blocks: registry } = onComputer(computer);
        const [entries, panels, projects] = await Promise.all([registry.list(), panelsApi.list(computer), registry.projects()]);
        return { entries, panels, projects };
    }

    /**
     * Reads another computer's registry on its own, so one that doesn't answer keeps no refresh
     * waiting, and defines the blocks again once it answers. A computer that isn't paired isn't dialed.
     */
    function readOther(computer: string): void {
        const mine = (reads.get(computer) ?? 0) + 1;
        reads.set(computer, mine);
        if (!options.isPaired(computer)) {
            reading.delete(computer);
            others.set(computer, { unpaired: true });
            watching.get(computer)?.();
            watching.delete(computer);
            return;
        }
        reading.add(computer);
        const settle = (now: OtherRead) => {
            // a newer read of it, or the editor or the computer's blocks gone: this answer isn't theirs
            if (closed || reads.get(computer) !== mine) return;
            reading.delete(computer);
            const before = others.get(computer);
            others.set(computer, now);
            // the Library's computer couldn't be read: it says so once, and shows the built-ins meanwhile
            if ("failed" in now && !(before && "failed" in before) && computer === options.shownComputer()) {
                options.onNotice({ kind: "failed", title: `Couldn't load the blocks of ${options.computerName(computer)}`, text: now.failed });
            }
            registryChanged();
        };
        readRegistry(computer).then(
            (read) => settle({ read }),
            (err: unknown) => settle({ failed: errorMessage(err) }),
        );
    }

    /** Another computer's blocks aren't needed anymore: they're no longer read or heard. */
    function forget(computer: string): void {
        reads.set(computer, (reads.get(computer) ?? 0) + 1);
        reading.delete(computer);
        others.delete(computer);
        watching.get(computer)?.();
        watching.delete(computer);
    }

    /**
     * Defines every block the registry and `saved` name, and keeps what the Library shows.
     * `shown` holds the schemas of the blocks the canvas shows (or is about to).
     */
    async function defineBlocks(saved: Schemas, shown: Schemas): Promise<void> {
        // the other computers it takes: those of the blocks shown, and the one the Library shows
        const wanted = new Set(
            [...Object.values(shown).map((s) => splitPanel(s.panelId).computer), options.shownComputer()].filter(
                (computer): computer is string => computer !== undefined && computer !== options.computer,
            ),
        );
        for (const computer of [...others.keys(), ...reading]) if (!wanted.has(computer)) forget(computer);
        for (const computer of wanted) if (!others.has(computer) && !reading.has(computer)) readOther(computer);
        // the project's own computer's registry is what the canvas is drawn from
        const own = await readRegistry(options.computer);
        // a picture in a panel's folder is read from this page's computer: a panel only another one has shows its symbol
        const here = [options.computer, ...wanted].every(options.isThis) ? null : await panelsApi.list();
        // what is defined here is every editor's: another one, perhaps of another computer's project, has it now
        if (closed) return;
        // the other computers that have answered, as they last did
        const answered = [...wanted].flatMap((computer) => {
            const now = others.get(computer);
            return now && "read" in now ? [{ computer, ...now.read }] : [];
        });
        const entries: BlockInfo[] = [];
        const panelList: PanelItem[] = [];
        const offered: BlockProjectInfo[] = [];
        for (const { computer, ...read } of [{ computer: options.computer, ...own }, ...answered]) {
            const pictured = (panelId: string) => here === null || options.isThis(computer) || here.some((p) => p.id === panelId);
            const other = computer === options.computer ? null : fromComputer(read.entries, read.projects, computer);
            entries.push(...(other?.entries ?? read.entries));
            for (const p of read.panels) {
                const id = other ? panelOn(p.id, computer) : p.id;
                panelList.push({ ...(pictured(p.id) || !p.icon?.includes(".") ? p : { ...p, icon: undefined }), id });
            }
            for (const p of other?.projects ?? read.projects) {
                offered.push(pictured(splitPanel(p.panelId).panelId) || !p.image || p.image.startsWith("data:") ? p : { ...p, image: undefined });
            }
        }
        // ask for every dropdown's choices now, so the canvas and the Library show them. One on the canvas that
        // fails says so here; one only in the Library says so when its dropdown is opened, which asks again,
        // so a panel that isn't set up yet doesn't warn in every project
        // (a type's values, when its panel has a block on the canvas)
        const onCanvas = new Set(Object.values(shown).flatMap((s) => [`${s.panelId}\u0000${s.entry}`, s.panelId]));
        await Promise.all(
            choicesSources(entries, offered).map((source) =>
                refreshChoices(source).catch((err: unknown) => {
                    const panelId = "typeRef" in source ? source.typeRef.slice(0, source.typeRef.indexOf(":")) : source.panelId;
                    if (!onCanvas.has("typeRef" in source ? panelId : `${source.panelId}\u0000${source.entry}`)) return;
                    fail(`Couldn't load ${panelList.find((p) => p.id === panelId)?.name ?? panelId}'s choices`)(err);
                }),
            ),
        );
        if (closed) return;
        // each panel's colour, worked out over every panel at once so two never share one
        assignPanelStyles([...entries.map((e) => e.panelId), ...Object.values(saved).map((s) => s.panelId)]);
        const liveDefs = registryDefinitions(entries, offered);
        live = new Set(Object.keys(liveDefs.schemas));
        // a block whose panel is away keeps the shape it was saved with
        const away: BlockInfo[] = Object.entries(saved)
            .filter(([type]) => !live.has(type))
            .map(([, s]) => ({ panelId: s.panelId, entry: s.entry, schema: s.schema }));
        const awayDefs = registryDefinitions(away);
        define([...BUILTIN_BLOCKS, ...awayDefs.blocks, ...liveDefs.blocks]);
        schemas = { ...awayDefs.schemas, ...liveDefs.schemas };
        uses = { ...awayDefs.uses, ...liveDefs.uses };
        setResultBlocks({ ...awayDefs.results, ...liveDefs.results });
        // each other computer is heard for its registry's changes while its blocks are defined
        for (const computer of wanted) {
            if (!watching.has(computer) && options.isPaired(computer)) watching.set(computer, onComputer(computer).blocks.onRegistryChange(() => reread(computer)));
        }
        options.onRegistry({ panels: panelList, projects: offered, sections: liveDefs.sections });
    }

    /** Reads another computer's blocks again (its registry changed, it connected or went, or it was unpaired), if they're defined. */
    function reread(computer: string): void {
        if (!others.has(computer) && !reading.has(computer)) return;
        readOther(computer);
        // it isn't paired: that's known without asking
        if (!reading.has(computer)) registryChanged();
    }

    /** Defines the blocks once the refresh before it is done; `saved` and `shown` are read as it starts. */
    function refreshBlocks(saved: () => Schemas, shown: () => Schemas = saved): Promise<void> {
        // quiet: the earlier refresh's caller got its failure; this only orders the next one
        const next = refreshing.catch(() => undefined).then(() => defineBlocks(saved(), shown()));
        refreshing = next;
        return next;
    }

    // a registry change waiting to start: the changes after it are in its answer too
    let changeWaiting = false;
    /**
     * The registry changed: the blocks are defined again, every one known kept, and
     * the choices that fail are said for the blocks the canvas holds by then.
     */
    function registryChanged(): void {
        if (changeWaiting) return;
        changeWaiting = true;
        refreshBlocks(() => {
            changeWaiting = false;
            // what the project's computer offers is kept, and of another computer's only what has been on the canvas
            // (an undo can bring it back), so blocks only browsed in the Library don't stay defined as away ones
            const kept = new Set([...placed].flatMap((type) => [type, ...(uses[type] ?? [])]));
            return { ...Object.fromEntries(Object.entries(schemas).filter(([type, s]) => splitPanel(s.panelId).computer === undefined || kept.has(type))), ...canvasSchemas() };
        }, canvasSchemas).then(markAway, fail("The blocks couldn't be updated"));
    }

    /** Marks the blocks whose panel isn't offering them right now, or whose computer can't be reached. */
    function markAway(): void {
        const workspace = options.workspace();
        if (!workspace) return;
        for (const block of workspace.getAllBlocks(false)) {
            const saved = schemas[block.type];
            if (!saved) continue;
            block.setWarningText(live.has(block.type) ? null : awayText(saved.schema.name, splitPanel(saved.panelId).computer), "away");
        }
        markResults();
    }

    /** Why a block isn't available, or null while its computer is still being read for the first time. */
    function awayText(name: string, computer: string | undefined): string | null {
        if (!computer) return `${name} isn't available: its panel isn't running`;
        const now = others.get(computer);
        if (!now) return null;
        if ("unpaired" in now) return `${name} isn't available: its computer isn't paired with this one anymore`;
        if ("failed" in now) return `${name} isn't available: ${options.computerName(computer)} can't be reached (${now.failed})`;
        return `${name} isn't available: its panel isn't running on ${options.computerName(computer)}`;
    }

    /** Marks the result blocks whose block is gone, so they'd have nothing to read. */
    function markResults(): void {
        for (const block of options.workspace()?.getAllBlocks(false) ?? []) {
            if (parseRegistryBlockType(block.type)?.kind !== "result" || block.isInFlyout) continue;
            block.setWarningText(sourceOf(block) ? null : "The block this reads is gone. Drag a new one out of its gear", "result");
        }
    }

    // every block type that has been on the canvas since it opened
    const placed = new Set<string>();

    /** Blocks were put on the canvas (a create event names each, inner ones too): they stay defined while it's open, so an undo finds them. */
    function placedOnCanvas(types: string[]): void {
        for (const type of types) placed.add(type);
    }

    /** The schemas of the blocks on the canvas, and of what they use. */
    function canvasSchemas(): Schemas {
        const used = new Set((options.workspace()?.getAllBlocks(false) ?? []).flatMap((b) => [b.type, ...(uses[b.type] ?? [])]));
        return Object.fromEntries(Object.entries(schemas).filter(([type]) => used.has(type)));
    }

    /** The canvas as it is now, with the schemas of the blocks on it. */
    function snapshot(): SavedFlows {
        const workspace = canvas();
        if (!loaded()) throw new Error("The flows haven't loaded, so the canvas holds none of them");
        return { workspace: Blockly.serialization.workspaces.save(workspace) as SavedWorkspace, schemas: canvasSchemas() };
    }

    let discarded = false;

    /**
     * Saves the canvas now, when it differs from what the service holds;
     * rejects with why it didn't save. A canvas whose flows didn't load is
     * read-only, so it has nothing to save.
     */
    async function saveNow(): Promise<void> {
        clearTimeout(saveTimer);
        const workspace = options.workspace();
        if (!workspace || !loaded() || discarded) return saving;
        // the canvas is read now, before anything is waited on
        const flows = snapshot();
        const seen = edits;
        const text = JSON.stringify(flows.workspace);
        if (text !== stored) {
            stored = text;
            const preview = canvasPreview(workspace);
            saving = saving
                // quiet: the earlier save's failure was shown by its own handler; this only orders the next one
                .catch(() => undefined)
                .then(() => service.saveFlows({ project: options.project, flows, preview, by: editor }))
                .then(saved, (err: unknown) => {
                    stored = null;
                    throw err;
                });
            const mine = saving;
            sending = mine;
            const sent = () => {
                if (sending === mine) sending = null;
            };
            mine.then(sent, sent);
        }
        await saving;
        if (seen === edits) setUnsaved(false);
        void follow();
    }

    // Another window saved other flows. The newest save is the one kept, so one this editor still has to send, or is
    // sending, wins: until then the canvas isn't touched, and after it what the service holds is shown.
    let behind = false;
    let following = false;
    async function follow(): Promise<void> {
        const busy = () => closed || !loaded() || unsaved() || sending !== null || (options.workspace()?.isDragging() ?? true);
        if (!behind || following || busy()) return;
        following = true;
        behind = false;
        const seen = edits;
        try {
            const flows = ownFlows(await service.loadFlows({ project: options.project }));
            if (JSON.stringify(flows.workspace) !== stored) {
                await refreshBlocks(() => ({ ...schemas, ...flows.schemas }), () => flows.schemas);
                // an edit made and saved meanwhile is newer than what was read
                if (busy() || seen !== edits) behind = true;
                else show(flows);
            }
        } catch (err) {
            // the next save made elsewhere, or the computer coming back, tries again
            if (!closed) fail("Couldn't show the changes made in another window")(err);
        } finally {
            following = false;
        }
        // another was saved while this one was read
        if (behind) void follow();
    }

    /** Scrolls the canvas so its flows start at the top-left of what shows, as a project opens. */
    function showFromStart(workspace: Blockly.WorkspaceSvg): void {
        // drawn first: the canvas only scrolls as far as what is on it reaches
        Blockly.renderManagement.triggerQueuedRenders(workspace);
        // the blocks' own corner: the canvas's bounds take in what else it holds, such as a results tray
        const stacks = workspace.getTopBlocks(false).map((block) => block.getBoundingRectangle());
        const left = stacks.length ? Math.min(...stacks.map((r) => r.left)) : 0;
        const top = stacks.length ? Math.min(...stacks.map((r) => r.top)) : 0;
        const start = options.start();
        // scrollX and scrollY put the origin that far from the top-left of what shows
        workspace.scroll(start.left - left * workspace.scale, start.top - top * workspace.scale);
    }

    /** Puts other flows on the canvas, the person looking at the same place of it. */
    function show(flows: SavedFlows): void {
        const workspace = canvas();
        const { scale, scrollX, scrollY } = workspace;
        const selected = Blockly.common.getSelected()?.id;
        try {
            Blockly.serialization.workspaces.load(flows.workspace, workspace);
        } catch (err) {
            // part of them is on the canvas, and must not be saved over the whole
            setLoaded(false);
            workspace.setIsReadOnly(true);
            setLoadError(errorMessage(err));
            return;
        }
        // undoing steps made on the flows before these would change these
        workspace.clearUndo();
        // drawn first: the canvas only scrolls as far as what is on it reaches
        Blockly.renderManagement.triggerQueuedRenders(workspace);
        workspace.setScale(scale);
        workspace.scroll(scrollX, scrollY);
        if (selected) workspace.getBlockById(selected)?.select();
        markAway();
        stored = JSON.stringify(snapshot().workspace);
        options.onLoaded();
    }

    // a save that failed is a toast, which stays once the editor has closed
    // and goes once a save goes through
    let notSavedToast: string | undefined;
    const notSaved = (err: unknown) => void (notSavedToast = showError(NOT_SAVED, err));
    function saved(): void {
        if (notSavedToast) dismissToast(notSavedToast);
        notSavedToast = undefined;
    }
    /** Saves what isn't saved yet, as the editor or the page goes: the canvas is read as it is, even before Blockly tells of its last change. */
    const saveLeaving = () => void saveNow().catch(notSaved);
    window.addEventListener("pagehide", saveLeaving);

    /**
     * A change on the canvas: an edit is saved once the edits pause. A change
     * that leaves the canvas as the service holds it (a load, a theme, a
     * warning) is not one, so the page isn't marked unsaved for it.
     */
    function edited(): void {
        if (!loaded() || closed) return;
        // a drag that changed nothing may have kept another window's flows waiting
        if (!unsaved() && JSON.stringify(snapshot().workspace) === stored) return void follow();
        discarded = false;
        edits++;
        setUnsaved(true);
        saveSoon();
    }

    /** Saves once the edits pause; a block still being dragged isn't anywhere yet. */
    function saveSoon(): void {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            if (options.workspace()?.isDragging()) saveSoon();
            else void saveNow().catch(notSaved);
        }, SAVE_DELAY_MS);
    }

    /** The edits go (with a project being deleted, or left without them): none still waiting is sent, until there is another. */
    function discard(): void {
        discarded = true;
        clearTimeout(saveTimer);
        edits++;
        setUnsaved(false);
    }

    /** Saves the latest edits now, saying why when they didn't save. */
    async function flush(): Promise<{ ok: true } | { ok: false; message: string }> {
        try {
            await saveNow();
            return { ok: true };
        } catch (err) {
            return { ok: false, message: errorMessage(err) };
        }
    }

    // the newest load: an older one that answers late leaves the canvas to it
    const loads = createLatest();
    /**
     * Shows the flows the service has now: on opening, after a backup is
     * loaded, or again after a load that failed. Until they're shown the
     * canvas is read-only; a load that fails leaves it so, and says why
     * (loadError).
     */
    async function load(): Promise<void> {
        const workspace = canvas();
        const current = loads();
        // the canvas shows what the service has, in place of any edit not sent
        discard();
        setLoaded(false);
        workspace.setIsReadOnly(true);
        try {
            const flows = ownFlows(await service.loadFlows({ project: options.project }));
            await refreshBlocks(() => flows.schemas);
            if (!current() || closed) return;
            Blockly.serialization.workspaces.load(flows.workspace, workspace);
            showFromStart(workspace);
            markAway();
            workspace.setIsReadOnly(false);
            setLoadError(null);
            setLoaded(true);
            stored = JSON.stringify(snapshot().workspace);
            const preview = options.needsPreview() ? canvasPreview(workspace) : null;
            if (preview) service.setPreview({ project: options.project, preview }).catch(notSaved);
            options.onLoaded();
            // another window saved while these were on their way
            void follow();
        } catch (err) {
            if (current()) setLoadError(errorMessage(err));
        }
    }

    /** A file's flows, added below what the canvas holds, and saved. */
    async function addFlows(file: SavedFlows): Promise<void> {
        const workspace = canvas();
        const flows = ownFlows(file);
        if (!loaded()) throw new Error("The canvas has not loaded yet, so nothing can be added to it.");
        // the file's blocks take their shape from its schemas where their panel is away
        await refreshBlocks(
            () => ({ ...flows.schemas, ...schemas }),
            () => ({ ...flows.schemas, ...canvasSchemas() }),
        );
        const below = workspace.getTopBlocks(false).reduce((y, b) => Math.max(y, b.getBoundingRectangle().bottom), -Infinity);
        const fileTop = Math.min(...(flows.workspace.blocks?.blocks ?? []).map((b) => b.y ?? 0));
        const shift = Number.isFinite(below) && Number.isFinite(fileTop) ? below + uiGap() * 4 - fileTop : 0;
        appendWorkspace(workspace, flows.workspace, shift);
        markAway();
        await saveNow();
    }

    return {
        loaded,
        loadError,
        /** an edit the service doesn't hold yet, or whose save failed */
        unsaved,
        load,
        registryChanged,
        reread,
        placedOnCanvas,
        markResults,
        snapshot,
        saveNow,
        edited,
        discard,
        flush,
        addFlows,
        /** other flows were saved, by that editor or (null) from a backup */
        savedElsewhere: (by: string | null) => {
            if (by === editor) return;
            behind = true;
            void follow();
        },
        /** a block being dragged was let go */
        dropped: () => void follow(),
        /** the project's computer is back */
        reconnected: () => {
            if (loadError()) return void load();
            // its panels may have come, gone or changed meanwhile
            registryChanged();
            behind = true;
            if (unsaved()) void saveNow().catch(notSaved);
            else void follow();
        },
        /** the schema a block on the canvas was defined from, if it is a registry block */
        schemaOf: (type: string) => schemas[type]?.schema,
        /** The editor goes: what isn't saved is sent from the canvas as it is now, before the canvas goes. */
        dispose: () => {
            closed = true;
            for (const computer of [...others.keys(), ...reading]) forget(computer);
            window.removeEventListener("pagehide", saveLeaving);
            saveLeaving();
        },
    };
}
