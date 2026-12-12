// The Blocks editor for one project: a top bar with its name, menus, its
// switch, Stop and Run, then the Library (a rail of categories, and the
// chosen one's blocks in Blockly's flyout) and the canvas, with a dock under
// it for the run log. A one-off failure is a toast; flows that can't load
// say why over the canvas. Edits save as you make them; the service runs
// the flows.
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, untrack } from "solid-js";
import * as Blockly from "blockly";
import { onComputer, setUnsavedChanges } from "@mileniumhq/paperapi";
import {
    PaperButton,
    PaperContextMenuItem,
    PaperEffect,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperMenuBar,
    PaperMenuBarMenu,
    PaperModal,
    PaperPresence,
    PaperSeparator,
    PaperText,
    PaperToggle,
    createAction,
    showError,
    showToast,
    computerAway,
    createHostBars,
    createPlace,
} from "@mileniumhq/paperui";
import { builtinBlocks, builtinPlaceholder } from "./lib/blockDefs";
import { followInputs, registerChoicesField, setChoicesProject } from "./lib/choicesField";
import { setLibraryTop, uiGap, type LibraryFlyout } from "./lib/libraryFlyout";
import { tokenPixels } from "./lib/tokens";
import { loadBlockFonts } from "./lib/paperRenderer";
import { lookOf, setComputerLooks, setPanelIcons } from "./lib/blockStyles";
import { HEADING_KIND, type HeadingInfo } from "./lib/libraryHeading";
import { setTextPlaceholders } from "./lib/textField";
import type { TrashState } from "./lib/trashZone";
import { createCanvas, resizeCanvas, type Canvas } from "./lib/canvas";
import "./lib/undrawnFields";
import { BUILTIN, parseEntry, parseRegistryBlockType, splitPanel, splitTypeRef } from "./lib/names";
import { isScheduleHat } from "./lib/schedule";
import { scheduleOff, nextRunText, showNextRun } from "./lib/scheduleFields";
import { showProgress } from "./lib/progress";
import { Console } from "./Console";
import { blocksOn, type Notice } from "./bridge";
import { PANEL_ID, PANEL_NAME, blocksContract, type SavedFlows } from "./panel";
import { autoStart, createRunsOn, switchFailed, type PlacedProject, type ProjectsState } from "./projects/state";
import { DeleteProjectModal, ProjectNameField, RenameProjectModal } from "./projects/ProjectDialogs";
import { NewProjectModal } from "./projects/NewProjectModal";
import { createFileActions } from "./FileActions";
import { askNamed, askSecret, BlocklyDialogs } from "./BlocklyDialogs";
import { setSecretEditor } from "./lib/secretField";
import { newSecretName } from "./lib/secretNames";
import { LibraryHeader, LibraryRail } from "./Library";
import { createLibraryModel } from "./libraryModel";
import { createEditorFlows, define } from "./editorFlows";
import { t } from "./lang";
import styles from "./Editor.module.css";

const HEADING_CLASSES: HeadingInfo["classes"] = { heading: styles.heading!, icon: styles.headingIcon!, badge: styles.headingBadge!, badgeText: styles.headingBadgeText! };

export default function Editor(props: {
    project: () => PlacedProject;
    projects: ProjectsState;
    /** takes the way out while the project's computer is away */
    onLeaveAway: (leave: () => void) => void;
    onHome: () => void;
    onOpen: (project: PlacedProject) => void;
}) {
    // the project and its computer stay the same for as long as this editor is open
    const { id: projectId, computer } = untrack(props.project);
    const service = blocksOn(computer);
    const { blocks, secrets: vault } = onComputer(computer);
    /** the registry a block's panel (as blocks name it) is asked on: its own computer's */
    const registryOf = (named: string | undefined) => (named ? onComputer(named).blocks : blocks);
    const place = createMemo(() => props.projects.computer(computer));
    const state = () => place()?.state ?? blocksContract.state.initial;
    let host!: HTMLDivElement;
    let trashTile!: HTMLDivElement;
    let expandButton!: HTMLDivElement;
    const [trash, setTrash] = createSignal<TrashState>({ dragging: false, over: false });
    let workspace: Blockly.WorkspaceSvg | undefined;
    // the Library is collapsed as the person chose, or else while the editor is too narrow
    // for it to leave the canvas the larger share
    const [collapseChoice, setCollapsed] = createSignal<boolean | null>(null);
    const [narrow, setNarrow] = createSignal(false);
    const collapsed = () => collapseChoice() ?? narrow();
    const [ready, setReady] = createSignal(false);
    // the newest log line already pointed at on the canvas
    let shownLogId = 0;
    // the newest one when Run last cleared the canvas of what earlier runs said
    let clearedLogId = 0;

    const notify = (notice: Notice) =>
        void (notice.kind === "failed" ? showError(notice.title, notice.text) : showToast({ variant: "success", title: notice.title, message: notice.text }));
    // what it says keeps each log line that stays as it was (keepUnchanged): a new one adds one row
    // to the console rather than handing it a whole new list of rows
    const running = () => state().running[projectId] ?? 0;
    const log = createMemo(() => state().log.filter((entry) => entry.project === projectId));

    const library = createLibraryModel({ computer, workspace: () => workspace, ready, headingClasses: HEADING_CLASSES });
    const flows = createEditorFlows({
        project: projectId,
        computer,
        service,
        isThis: (id) => props.projects.computer(id)?.isThis ?? false,
        isPaired: (id) => props.projects.computer(id) !== undefined,
        computerName: (id) => lookOf(id).name,
        shownComputer: library.shownComputer,
        workspace: () => workspace,
        onRegistry: library.setRegistry,
        onNotice: notify,
        // the log lines from before the flows were shown are on the blocks they name, and the running ones fill as far as they've come
        onLoaded: () => {
            shownLogId = clearedLogId;
            showErrors();
            showRunProgress();
        },
        needsPreview: () => props.project().preview === null,
        // a gap in, and under the Library's button when it's collapsed
        start: () => ({ left: uiGap(), top: collapsed() ? expandButton.offsetTop + expandButton.offsetHeight + uiGap() : uiGap() }),
    });
    // Try again waits on the load it started; a load that fails says why over the canvas
    const [loadingAgain, setLoadingAgain] = createSignal(false);
    const loadAgain = () => {
        setLoadingAgain(true);
        void flows.load().finally(() => setLoadingAgain(false));
    };

    // each schedule hat says when it next runs, as the service worked it out, read again each half minute
    const [clock, setClock] = createSignal(Date.now());
    const ticking = setInterval(() => setClock(Date.now()), 30_000);
    onCleanup(() => clearInterval(ticking));
    function showNextRuns(): void {
        if (!workspace || !flows.loaded()) return;
        const enabled = props.project().enabled;
        const next = state().nextRuns[projectId] ?? {};
        const now = clock();
        for (const block of workspace.getTopBlocks(false)) {
            if (!isScheduleHat(block.type)) continue;
            const at = next[block.id];
            showNextRun(block, !block.isEnabled() ? null : !enabled ? scheduleOff() : at === undefined ? null : nextRunText(at, now));
        }
    }
    const nextRuns = createMemo(() => state().nextRuns[projectId]);
    createEffect(on([nextRuns, () => props.project().enabled, flows.loaded, clock], () => showNextRuns()));

    function showErrors(): void {
        if (!workspace) return;
        const entries = untrack(state).log;
        for (const entry of entries) {
            if (entry.id <= shownLogId) continue;
            if (entry.project === projectId && entry.level === "error" && entry.blockId) workspace.getBlockById(entry.blockId)?.setWarningText(entry.message, "run");
        }
        shownLogId = Math.max(shownLogId, entries.at(-1)?.id ?? 0);
    }

    createEffect(on(() => state().log, showErrors));

    // how far each of the project's running blocks that says so has come, as its service says
    const [progress, setProgress] = createSignal<Record<string, number>>({});
    onCleanup(service.keyed.progress.follow(projectId)((now) => setProgress(now ?? {})));
    service.keyed.progress.read(projectId).then(
        (now) => setProgress(now ?? {}),
        (err: unknown) => showError(t("editor.progressFailed"), err),
    );
    // the blocks filled now, so one that's done is emptied
    let filled = new Set<string>();
    function showRunProgress(): void {
        if (!workspace || !flows.loaded()) return;
        const now = untrack(progress);
        for (const id of filled) {
            const block = workspace.getBlockById(id);
            if (block && !Object.hasOwn(now, id)) showProgress(block, null);
        }
        for (const [id, done] of Object.entries(now)) {
            const block = workspace.getBlockById(id);
            if (block) showProgress(block, done);
        }
        filled = new Set(Object.keys(now));
    }
    createEffect(on(progress, showRunProgress, { defer: true }));
    // another computer's blocks shown in the Library are defined, or the project's again
    createEffect(on(library.shownComputer, () => flows.registryChanged(), { defer: true }));
    // whether each other computer can be asked, by its id: one that connects, goes or is unpaired is read again
    const reachable = createMemo(
        () => new Map(props.projects.computers().filter((c) => c.id !== computer).map((c) => [c.id, c.status !== "off" && c.status !== "connecting"])),
        undefined,
        { equals: (before, after) => before.size === after.size && [...after].every(([id, can]) => before.get(id) === can) },
    );
    createEffect(
        on(reachable, (now, before) => {
            for (const id of new Set([...now.keys(), ...(before?.keys() ?? [])])) if (now.get(id) !== before?.get(id)) flows.reread(id);
        }, { defer: true }),
    );
    // the computer the Library shows was unpaired: it shows the project's again
    createEffect(
        on([library.shownComputer, props.projects.computers], ([shown]) => {
            if (shown !== computer && !props.projects.computer(shown)) library.chooseComputer(computer);
        }),
    );
    // the computers the Library can show: one that's off or still connecting can't be read, but one where Blocks
    // itself is missing, disabled or outdated still offers its other panels' blocks
    const libraryComputers = createMemo(() =>
        props.projects.computers().map((c) => ({ id: c.id, name: c.name, icon: c.icon, status: c.status === "off" || c.status === "connecting" ? c.status : ("connected" as const) })),
    );
    // it's back: an edit that couldn't be sent is, and what was saved meanwhile is shown
    const connected = createMemo(() => place()?.status === "connected");
    createEffect(on(connected, (back) => back && flows.reconnected(), { defer: true }));

    // the section last jumped to in the list shown, which the Section menu says
    const [jumpedTo, setJumpedTo] = createSignal("");
    /** Scrolls the list to a section's heading. */
    function jump(section: string): void {
        const before = untrack(jumpedTo);
        setJumpedTo(section);
        try {
            const flyout = workspace?.getFlyout();
            const list = flyout?.getWorkspace();
            if (!flyout || !list?.scrollbar) throw new Error(t("editor.listNotDrawn"));
            const heading = flyout.getContents().filter((item) => item.getType() === HEADING_KIND)[library.sectionNames().indexOf(section)];
            if (!heading) throw new Error(t("editor.noSection", { section }));
            list.scrollbar.setY(heading.getElement().getBoundingRectangle().top * list.scale);
        } catch (err) {
            setJumpedTo(before);
            showError(t("editor.jumpFailed"), err);
        }
    }

    onMount(() => {
        registerChoicesField({
            // another computer's block asks that computer
            fetch: (s) => {
                if (!("typeRef" in s)) {
                    const { panelId, computer: on } = splitPanel(s.panelId);
                    return registryOf(on).choices(panelId, s.entry, s.input, s.inputs ? { inputs: s.inputs } : {});
                }
                const { typeRef, computer: on } = splitTypeRef(s.typeRef);
                return registryOf(on).typeChoices(typeRef, s.project ? { project: s.project } : {});
            },
            report: (text) => showError(t("editor.choicesFailed"), text),
            prompt: askNamed,
        });
        // a type's values are listed in the project of the block they're in, when it's one of the type's own panel's
        setChoicesProject((holder, typeRef) => {
            const name = holder ? parseRegistryBlockType(holder.type) : null;
            if (!name || name.panelId !== typeRef.slice(0, typeRef.indexOf(":"))) return undefined;
            return parseEntry(name.entry).project;
        });
        define(builtinBlocks());
        setPanelIcons(library.blockIcon);
        // a block of another computer shows which, by its name and symbol as they are now
        setComputerLooks((id) => {
            const found = props.projects.computer(id);
            return found && { name: found.name, icon: found.icon };
        });
        // an empty socket says what goes in it: the panel's name for the input, or a built-in's
        setTextPlaceholders((parent, input, own) => {
            if (!parent || !input) return own ?? builtinPlaceholder(null);
            const schema = flows.schemaOf(parent.type);
            if (!schema) return own ?? builtinPlaceholder(input);
            if (schema.kind === "type") return schema.name;
            const named = "inputs" in schema ? schema.inputs?.[input]?.name : undefined;
            if (!named) throw new Error(`${schema.name} has no input ${input}`);
            return named;
        });
        // a Secret block shows ••••• once this computer's vault holds its secret
        let vaulted = new Set<string>();
        const showSecrets = () => {
            for (const block of workspace?.getAllBlocks(false) ?? []) if (block.type === BUILTIN.secret) block.getField("SECRET")?.forceRerender();
        };
        setSecretEditor({
            holds: (name) => vaulted.has(name),
            ask: async (_field, placeholder, set) => {
                let answer: Awaited<ReturnType<typeof askSecret>>;
                try {
                    answer = await askSecret(placeholder, set);
                } catch (err) {
                    showError(t("editor.secretAskFailed"), err);
                    return null;
                }
                if (answer === null) return null;
                if (answer === "clear") return "";
                // a new name each time, so a copy of this block keeps the secret it had
                const name = newSecretName();
                try {
                    await vault.set(name, answer.value, PANEL_ID);
                } catch (err) {
                    showError(t("editor.secretKeepFailed"), err);
                    return null;
                }
                vaulted = new Set([...vaulted, name]);
                return name;
            },
        });
        vault.list(PANEL_ID).then(
            (names) => {
                vaulted = new Set(names);
                showSecrets();
            },
            (err) => showError(t("editor.secretsReadFailed"), err),
        );
        let closed = false;
        let canvas: Canvas | undefined;
        let offRegistry: (() => void) | undefined;
        const offSaved = service.events.saved((saved) => saved.project === projectId && flows.savedElsewhere(saved.by));

        const start = () => {
            if (closed) return;
            canvas = createCanvas(host, {
                trash: trashTile,
                onTrash: setTrash,
                resultsTrayClass: styles.resultsTray!,
                onThemeFailed: (err) => showError(t("editor.themeFailed"), err),
                onChange: (event) => {
                    if (event.type === Blockly.Events.VAR_CREATE || event.type === Blockly.Events.VAR_DELETE || event.type === Blockly.Events.VAR_RENAME) {
                        library.variablesChanged();
                    }
                    if (!event.isUiEvent) library.setFunctionsShape(JSON.stringify(Blockly.Procedures.allProcedures(workspace!)));
                    // a schedule hat dropped on or switched off says so before the service answers
                    if (!event.isUiEvent) untrack(showNextRuns);
                    if (event.type === Blockly.Events.BLOCK_DRAG && !(event as Blockly.Events.BlockDrag).isStart) flows.dropped();
                    if (event.type === Blockly.Events.BLOCK_CREATE) flows.placedOnCanvas(((event as Blockly.Events.BlockCreate).ids ?? []).flatMap((id) => Blockly.Workspace.getById(event.workspaceId!)?.getBlockById(id)?.type ?? []));
                    if (!flows.loaded() || event.isUiEvent) return;
                    // a dropdown that follows the input just changed checks its value against what it offers now
                    void followInputs(event);
                    if (event.type === Blockly.Events.BLOCK_CREATE || event.type === Blockly.Events.BLOCK_DELETE) flows.markResults();
                    flows.edited();
                },
            });
            workspace = canvas.workspace;
            offRegistry = blocks.onRegistryChange(flows.registryChanged);
            flows.load().catch((err) => showError(t("editor.loadFailed"), err));
            setReady(true);
        };
        // Blockly measures text as it draws, so it waits for the font
        loadBlockFonts().then(start, (err) => showError(t("editor.drawFailed"), err));

        onCleanup(() => {
            closed = true;
            setSecretEditor(null);
            flows.dispose();
            offSaved();
            offRegistry?.();
            canvas?.dispose();
        });
    });

    // the list follows the chosen category, project and search
    // and starts at the top only for a different list: a variable, a function or a block
    // refresh redraws the list where the person is reading it
    let shownList = "";
    createEffect(
        on([library.flyout, library.definitions, library.shownComputer, library.selected, library.shownProject, library.query, ready], ([contents, , shown, selected, project, query, drawn]) => {
            if (!drawn || !workspace) return;
            const list = JSON.stringify([shown, selected, project, query]);
            workspace.updateToolbox({ kind: "flyoutToolbox", contents } as unknown as Blockly.utils.toolbox.ToolboxDefinition);
            if (list !== shownList) {
                workspace.getFlyout()?.scrollToStart();
                setJumpedTo("");
            }
            shownList = list;
        }),
    );

    // the Library is hidden while it's collapsed, and while the flows couldn't be loaded
    const libraryShown = () => !collapsed() && !flows.loadError();
    // the list (Blockly's) moves in and out with the rail and the header (PaperPresence):
    // it goes once its way out has played, and a newer open or collapse drops an older one's end
    let libraryMove = 0;
    let body!: HTMLDivElement;
    createEffect(
        on([libraryShown, ready], ([shown, drawn], previous) => {
            if (!drawn || !workspace) return;
            const flyout = workspace.getFlyout() as LibraryFlyout | null;
            if (!flyout) return;
            const list = flyout.element();
            const move = ++libraryMove;
            // the flows go along with the Library, out of its way and back
            const moving = [list, workspace.getCanvas(), workspace.getBubbleCanvas()];
            const still = () => {
                for (const el of moving) el.classList.remove(styles.libraryEnter!, styles.libraryExit!);
            };
            still();
            const settle = () => {
                if (move !== libraryMove || !workspace) return;
                if (!shown) flyout.setShown(false);
                still();
                resizeCanvas(workspace);
            };
            // drawn for the first time: as it is, with nothing to move from
            if (!previous?.[1]) {
                flyout.setShown(shown);
                return settle();
            }
            // the canvas makes room at once, and the flows slide over from where they were as the Library comes in
            if (shown) {
                flyout.setShown(true);
                resizeCanvas(workspace);
            }
            // the whole Library moves its own width, the rail and the list together
            body.style.setProperty("--library-slide", `${list.getBoundingClientRect().right - body.getBoundingClientRect().left}px`);
            // read between the classes, so the way out doesn't pick up where the way in left off
            void getComputedStyle(list).animationName;
            for (const el of moving) el.classList.add(shown ? styles.libraryEnter! : styles.libraryExit!);
            // quiet: a newer move took the list over, and that one settles it
            void Promise.all(list.getAnimations().map((animation) => animation.finished)).then(settle, () => {});
        }),
    );

    /** Narrow: the editor is less wide than the room the Library and the canvas need side by side. */
    const bodyRef = (el: HTMLDivElement) => {
        body = el;
        const measure = () => setNarrow(el.clientWidth < tokenPixels("--paper-size-panel-wide"));
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        // measured on mount too, before the canvas is drawn: a narrow editor draws it with the Library collapsed
        onMount(measure);
        onCleanup(() => observer.disconnect());
    };

    /** The list starts where the header ends. */
    const headerRef = (el: HTMLDivElement) => {
        const observer = new ResizeObserver(() => {
            setLibraryTop(el.offsetHeight);
            workspace?.getFlyout()?.position();
        });
        observer.observe(el);
        onCleanup(() => observer.disconnect());
    };

    const zoom = (by: number) => workspace?.zoomCenter(by);
    const resetView = () => {
        if (!workspace) return;
        workspace.setScale(workspace.options.zoomOptions.startScale);
        workspace.scrollCenter();
    };

    // a failure is a toast, which closes once the same thing goes through
    const runs = createAction();
    const run = () => {
        for (const block of workspace?.getAllBlocks(false) ?? []) block.setWarningText(null, "run");
        clearedLogId = shownLogId;
        // Run starts what is saved, so the latest edits go first
        void runs.run(t("editor.runFailed"), async () => {
            await flows.saveNow();
            await service.calls.runFlows({ project: projectId });
        });
    };

    // the project changes the menus make, one at a time
    const changes = createAction();
    const working = changes.busy;
    const change = async (failed: string, work: () => Promise<void>) => {
        if (!working()) await changes.run(failed, work);
    };
    // the latest edits are saved before the canvas goes, before a copy is made
    // of what was saved, and before anything new is made, so a save that fails
    // leaves nothing made behind
    const saveFirst = async (forCopy = false) => {
        const saved = await flows.flush();
        if (!saved.ok) throw new Error(forCopy ? t("editor.unsavedForCopy", { reason: saved.message }) : t("editor.unsaved", { reason: saved.message }));
    };
    // New project asks what to start with; this one's edits are saved first, so a save that fails leaves nothing made
    const [creating, setCreating] = createSignal(false);
    const runsOn = createRunsOn(props.projects, () => computer);
    const newProject = async (on: string, start: { name?: string; flows?: SavedFlows }) => {
        await saveFirst();
        const made = await props.projects.create(on, start.name, start.flows);
        props.onOpen(made);
    };
    const copyProject = () =>
        change(t("editor.copyFailed"), async () => {
            await saveFirst(true);
            const copy = await props.projects.duplicate(props.project());
            props.onOpen(copy);
        });
    const goHome = () =>
        change(t("editor.closeFailed"), async () => {
            await saveFirst();
            props.onHome();
        });
    // the switch flips on its own, never waiting on another change; it moves once the service says so
    const switching = createAction();
    const setEnabled = (enabled: boolean) => switching.run(switchFailed(enabled), () => props.projects.setEnabled(props.project(), enabled));
    const [renaming, setRenaming] = createSignal(false);
    const [deleting, setDeleting] = createSignal(false);

    // Paperboard asks before it restarts or uninstalls the panel while an edit isn't saved: it is
    // saved then, and a save that fails asks whether to go without it
    const [leaving, setLeaving] = createSignal<{ why: string; answer: (leave: boolean) => void } | null>(null);
    const answerLeave = (leave: boolean) => {
        leaving()?.answer(leave);
        setLeaving(null);
    };
    const confirmLeave = async () => {
        const saved = await flows.flush();
        if (saved.ok) return true;
        return askLeave(saved.message);
    };
    const askLeave = (why: string) => {
        answerLeave(false);
        return new Promise<boolean>((answer) => setLeaving({ why, answer }));
    };
    const leaveAway = () => {
        const away = flows.unsaved() && computerAway(place(), PANEL_NAME);
        if (!away) return props.onHome();
        void askLeave(t("editor.awayTitle", { title: away.title })).then((leave) => {
            if (!leave) return;
            flows.discard();
            props.onHome();
        });
    };
    props.onLeaveAway(leaveAway);
    // the app's bar goes back
    const hostBars = createHostBars();
    createPlace({
        open: () => true,
        title: () => props.project().name,
        onBack: () => (computerAway(place(), PANEL_NAME) ? leaveAway() : void goHome()),
    });
    createEffect(on(flows.unsaved, (unsaved) => setUnsavedChanges(unsaved ? confirmLeave : null)));
    onCleanup(() => {
        answerLeave(false);
        setUnsavedChanges(null);
    });

    const file = createFileActions({
        computer,
        name: () => props.project().name,
        loaded: flows.loaded,
        snapshot: flows.snapshot,
        add: flows.addFlows,
        flush: flows.flush,
        reload: async () => {
            await flows.load();
            const failed = flows.loadError();
            if (failed) throw new Error(failed);
        },
        onNotice: notify,
    });

    return (
        <PaperFlex direction="column" fullWidth fullHeight>
            <div class={styles.topbar}>
                <PaperFlex direction="row" align="center" gap="half" padding="half" background="surface" fullWidth>
                    <Show when={!hostBars()}>
                        <PaperButton icon variant="text" title={t("common.allProjects")} aria-label={t("common.allProjects")} disabled={working()} onClick={() => void goHome()}>
                            <PaperIcon>arrow_back</PaperIcon>
                        </PaperButton>
                    </Show>
                    <PaperFlex direction="column" align="flex-start" gap="onefourth">
                        <PaperFlex direction="row" align="center" gap="half">
                            <ProjectNameField
                                name={props.project().name}
                                onRename={(name) => props.projects.rename(props.project(), name)}
                                onFailed={(err) => showError(t("projectDialogs.renameFailed"), err)}
                            />
                            {/* where it runs, as its card says: with one computer there's nowhere else */}
                            <Show when={props.projects.several()}>
                                <PaperFlex direction="row" align="center" gap="onefourth" title={t("editor.runsOn", { computer: props.project().computerName })}>
                                    <PaperIcon>{props.project().computerIcon}</PaperIcon>
                                    <PaperText preset="section">{props.project().computerName}</PaperText>
                                </PaperFlex>
                            </Show>
                        </PaperFlex>
                        <PaperMenuBar aria-label={props.project().name}>
                            <PaperMenuBarMenu label={t("editor.projectMenu")} size="tiny">
                                <PaperContextMenuItem icon="add" disabled={working()} onClick={() => setCreating(true)}>
                                    {t("home.newProject")}
                                </PaperContextMenuItem>
                                <PaperContextMenuItem icon="file_copy" disabled={working() || !ready()} onClick={() => void copyProject()}>
                                    {t("common.makeCopy")}
                                </PaperContextMenuItem>
                                <PaperContextMenuItem icon="edit" onClick={() => setRenaming(true)}>
                                    {t("common.rename")}
                                </PaperContextMenuItem>
                                <PaperSeparator role="separator" />
                                <PaperContextMenuItem icon="delete" danger onClick={() => setDeleting(true)}>
                                    {t("common.delete")}
                                </PaperContextMenuItem>
                            </PaperMenuBarMenu>
                            <PaperMenuBarMenu label={t("editor.fileMenu")} size="tiny">
                                <PaperContextMenuItem icon="file_export" disabled={file.busy() || !flows.loaded()} onClick={() => void file.exportFlows()}>
                                    {t("editor.export")}
                                </PaperContextMenuItem>
                                <PaperContextMenuItem icon="file_open" disabled={file.busy() || !flows.loaded()} onClick={() => void file.importFlows()}>
                                    {t("editor.import")}
                                </PaperContextMenuItem>
                            </PaperMenuBarMenu>
                            <PaperMenuBarMenu label={t("editor.backupMenu")} size="tiny">
                                <PaperContextMenuItem icon="backup" disabled={file.busy()} onClick={() => void file.createBackup()}>
                                    {t("editor.createBackup")}
                                </PaperContextMenuItem>
                                <PaperContextMenuItem icon="settings_backup_restore" disabled={file.busy()} onClick={() => void file.openLoad()}>
                                    {t("editor.loadBackup")}
                                </PaperContextMenuItem>
                            </PaperMenuBarMenu>
                        </PaperMenuBar>
                    </PaperFlex>
                    <PaperFlex direction="row" align="center" justify="flex-end" gap="full" paddingX="half" fullWidth>
                        <label>
                            <PaperFlex direction="row" align="center" gap="half">
                                <PaperToggle
                                    checked={props.project().enabled}
                                    aria-label={autoStart()}
                                    title={t("editor.autoStartHint")}
                                    onChange={setEnabled}
                                />
                                <PaperText preset="hint">{autoStart()}</PaperText>
                            </PaperFlex>
                        </label>
                        <PaperFlex direction="row" align="center" gap="half">
                            <PaperEffect variant="danger">
                                <PaperButton
                                    variant="danger"
                                    icon
                                    disabled={running() === 0}
                                    onClick={() => service.calls.stopFlows({ project: projectId }).catch((err) => showError(t("editor.stopFailed"), err))}
                                    title={t("editor.stop", { count: running() })}
                                    aria-label={t("editor.stopLabel")}
                                >
                                    <PaperIcon>stop</PaperIcon>
                                </PaperButton>
                            </PaperEffect>
                            <PaperEffect variant="success">
                                <PaperButton variant="success" icon disabled={!ready()} onClick={run} title={t("editor.runHint")} aria-label={t("editor.run")}>
                                    <PaperIcon>play_arrow</PaperIcon>
                                </PaperButton>
                            </PaperEffect>
                        </PaperFlex>
                    </PaperFlex>
                </PaperFlex>
            </div>
            <file.LoadBackupModal />
            <PaperModal
                open={leaving() !== null}
                title={t("editor.leaveTitle")}
                size="small"
                onClose={() => answerLeave(false)}
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => answerLeave(false)}>{t("editor.stay")}</PaperButton>
                        <PaperButton variant="danger" onClick={() => answerLeave(true)}>{t("editor.leave")}</PaperButton>
                    </>
                }
            >
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="text">{leaving()?.why}</PaperText>
                    <PaperText preset="hint">{t("editor.leaveHint")}</PaperText>
                </PaperFlex>
            </PaperModal>
            <NewProjectModal open={creating()} projects={props.projects} runsOn={runsOn} onCreate={newProject} onClose={() => setCreating(false)} />
            <RenameProjectModal project={renaming() ? props.project() : null} onRename={props.projects.rename} onClose={() => setRenaming(false)} />
            <DeleteProjectModal
                project={deleting() ? props.project() : null}
                onDelete={async (project) => {
                    // the project goes with its edits, so none is sent after it is gone
                    flows.discard();
                    try {
                        await props.projects.remove(project);
                    } catch (err) {
                        flows.edited();
                        throw err;
                    }
                    props.onHome();
                }}
                onClose={() => setDeleting(false)}
            />
            <div class={styles.body} ref={bodyRef}>
                <PaperPresence when={libraryShown()} enterClass={styles.libraryEnter} exitClass={styles.libraryExit}>
                    <LibraryRail builtins={library.builtins} panels={library.panels()} core={library.core()} selected={library.selected()} onSelect={library.choose} />
                </PaperPresence>
                <div class={styles.main}>
                    <div class={styles.stage}>
                        <div ref={host} class={styles.canvas} />
                        {/* the canvas holds none of the flows: it says why over them, until they load */}
                        <Show when={flows.loadError()}>
                            {(why) => (
                                <div class={styles.cover}>
                                    <PaperError
                                        fill
                                        title={t("editor.loadFailed")}
                                        error={why()}
                                        action={{ label: t("common.tryAgain"), disabled: loadingAgain(), onClick: loadAgain }}
                                    />
                                </div>
                            )}
                        </Show>
                        <Show when={!flows.loadError()}>
                            <Show when={collapsed()}>
                                <div ref={expandButton} class={styles.expand}>
                                    <PaperButton size="tiny" onClick={() => setCollapsed(false)} title={t("editor.openLibrary")}>
                                        <PaperIcon>menu_open</PaperIcon>
                                        {t("editor.library")}
                                    </PaperButton>
                                </div>
                            </Show>
                            <PaperPresence when={!collapsed()} enterClass={styles.libraryEnter} exitClass={styles.libraryExit}>
                                <LibraryHeader
                                    computers={libraryComputers()}
                                    computer={library.shownComputer()}
                                    onComputer={library.chooseComputer}
                                    category={library.category()}
                                    selected={library.selected()}
                                    search={library.search()}
                                    onSearch={library.typeSearch}
                                    count={library.count()}
                                    projects={library.projects()}
                                    project={library.shownProject()}
                                    onProject={library.chooseProject}
                                    sections={library.sectionNames()}
                                    section={jumpedTo()}
                                    onJump={jump}
                                    onCollapse={() => setCollapsed(true)}
                                    onCreateVariable={library.showsVariables() && ready() ? () => Blockly.Variables.createVariableButtonHandler(workspace!) : undefined}
                                    headerRef={headerRef}
                                />
                            </PaperPresence>
                        </Show>
                        <div class={styles.bottomRight}>
                            <PaperFlex direction="column" gap="half">
                                <PaperButton variant="primary" icon onClick={() => zoom(1)} title={t("editor.zoomIn")} aria-label={t("editor.zoomIn")}>
                                    <PaperIcon>add</PaperIcon>
                                </PaperButton>
                                <PaperButton variant="primary" icon onClick={() => zoom(-1)} title={t("editor.zoomOut")} aria-label={t("editor.zoomOut")}>
                                    <PaperIcon>remove</PaperIcon>
                                </PaperButton>
                                <PaperButton variant="primary" icon onClick={resetView} title={t("editor.resetView")} aria-label={t("editor.resetView")}>
                                    <PaperIcon>center_focus_strong</PaperIcon>
                                </PaperButton>
                            </PaperFlex>
                            <div
                                ref={trashTile}
                                class={styles.trash}
                                classList={{ [styles.trashDragging!]: trash().dragging, [styles.trashOver!]: trash().over }}
                                title={t("editor.trash")}
                            >
                                <PaperIcon>{trash().over ? "delete_forever" : "delete"}</PaperIcon>
                            </div>
                        </div>
                    </div>
                    <Show when={log().length > 0}>
                        <div class={styles.dock}>
                            <Console entries={log()} onClear={() => service.calls.clearLog({ project: projectId }).catch((err) => showError(t("editor.clearLogFailed"), err))} />
                        </div>
                    </Show>
                </div>
            </div>
            <BlocklyDialogs />
        </PaperFlex>
    );
}
