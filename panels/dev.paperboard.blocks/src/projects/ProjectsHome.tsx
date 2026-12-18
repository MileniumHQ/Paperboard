// The first thing Blocks shows: every project as a card with its canvas in
// miniature, newest edit first, and a way to start a new one.
import { createSignal, For, Index, onCleanup, Show } from "solid-js";
import {
    PaperBadge,
    PaperButton,
    PaperComputerNotes,
    PaperContextMenu,
    PaperContextMenuItem,
    PaperEffect,
    PaperEmptyState,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperLoader,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperPage,
    PaperPageHeader,
    PaperSeparator,
    PaperText,
    PaperToggle,
    computerNotes,
    createAction,
    useContextMenuState,
    type PaperComputerNotesProps,
} from "@mileniumhq/paperui";
import CanvasPreview from "./CanvasPreview";
import { DeleteProjectModal, RenameProjectModal } from "./ProjectDialogs";
import { NewProjectModal, startNewProject } from "./NewProjectModal";
import { autoStart, createRunsOn, editedText, switchFailed, type BlocksComputer, type PlacedProject, type ProjectRef, type ProjectsState } from "./state";
import { PANEL_NAME } from "../panel";
import { t } from "../lang";


export default function ProjectsHome(props: { projects: ProjectsState; onOpen: (project: PlacedProject) => void }) {
    // what fails is a toast, which closes once the same thing goes through; one change at a time
    const changes = createAction();
    const working = changes.busy;
    const change = async (failed: string, work: () => Promise<void>) => {
        if (!working()) await changes.run(failed, work);
    };

    // New project asks which computer runs it, when there are several
    const [creating, setCreating] = createSignal(false);
    const runsOn = createRunsOn(props.projects);
    const open = async (computer: string) => props.onOpen(await props.projects.create(computer));
    const startNew = () => startNewProject({ projects: props.projects, runsOn, open: () => setCreating(true), create: open, run: change });
    const duplicate = (project: ProjectRef) => change(t("home.copyFailed"), async () => { await props.projects.duplicate(project); });
    // a switch flips on its own, never waiting on another change, and moves once the service says so
    const switching = createAction();
    const setEnabled = (project: ProjectRef, enabled: boolean) => switching.run(switchFailed(enabled), () => props.projects.setEnabled(project, enabled));
    // what a service can't do stands, said in place, until it says it is over.
    // It reads its projects as it starts; after that failed, only when asked again
    const reading = createAction();
    const unlisted = (): PaperComputerNotesProps<BlocksComputer> => ({
        computers: props.projects.computers(),
        panel: PANEL_NAME,
        what: t("home.computerNotesWhat"),
        problem: (computer) => computer.state?.projectsError,
        onRetry: ({ id }) => void reading.run(t("home.readFailed"), () => props.projects.readAgain(id)),
        listed: (computer) => Boolean(computer.state?.projects.length),
    });

    const menu = useContextMenuState("below-right");
    const [menuFor, setMenuFor] = createSignal<PlacedProject | null>(null);
    const [renaming, setRenaming] = createSignal<PlacedProject | null>(null);
    const [deleting, setDeleting] = createSignal<PlacedProject | null>(null);
    const fromMenu = (act: (project: PlacedProject) => void) => () => {
        const project = menuFor();
        menu.close();
        if (project) act(project);
    };

    // the time each card says it was edited is read again each minute
    const [now, setNow] = createSignal(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 60_000);
    onCleanup(() => clearInterval(clock));

    // a computer that hasn't answered yet may have some
    const asking = () => props.projects.computers().some((computer) => computer.status === "connecting" && !computer.error && !computer.state);
    // shown as last seen: nothing is asked of it until its computer says it is so
    const held = (project: PlacedProject) => project.away || project.unconfirmed;
    // the menu's project, held or gone
    const menuHeld = () => {
        const project = menuFor();
        return !project || held(project);
    };
    const emptyShown = () => props.projects.list().length === 0 && !asking() && runsOn.runsOn() !== undefined && computerNotes(unlisted()).length === 0;

    const newProject = () => (
        <PaperEffect variant="success">
            <PaperButton variant="success" disabled={working() || runsOn.runsOn() === undefined} onClick={startNew}>
                <PaperIcon>add</PaperIcon>
                {t("home.newProject")}
            </PaperButton>
        </PaperEffect>
    );

    return (
        <PaperFlex fullWidth fullHeight overflowY="auto">
            <PaperPage width="wide">
                <PaperPageHeader icon="extension" title={t("home.title")}>
                    {/* an empty page offers this in its empty state instead */}
                    <Show when={props.projects.list().length > 0 || (!asking() && !emptyShown())}>{newProject()}</Show>
                </PaperPageHeader>
                <Index each={props.projects.computers()}>
                    {(computer) => (
                        <Show when={computer().state?.blocksError}>
                            {(why) => <PaperError title={props.projects.several() ? t("home.flowsCantDriveOn", { computer: computer().name }) : t("home.flowsCantDrive")} error={why()} />}
                        </Show>
                    )}
                </Index>
                <PaperComputerNotes {...unlisted()} />
                <Show when={props.projects.loaded()} fallback={<PaperLoader loaderStatus="indeterminate" label={t("home.loading")} />}>
                    <Show
                        when={props.projects.list().length > 0}
                        fallback={
                            // unreadable, or an unreachable computer that may have some, is not empty
                            <Show when={emptyShown()}>
                                <PaperEmptyState icon="extension" title={t("home.emptyTitle")} description={t("home.emptyDescription")}>
                                    {newProject()}
                                </PaperEmptyState>
                            </Show>
                        }
                    >
                        <PaperMediaCardGroup minCardWidth="card-min">
                            <For each={props.projects.list()}>
                                {(project) => (
                                    <PaperMediaCard
                                        effect={false}
                                        banner={<CanvasPreview preview={project.preview} />}
                                        // with one computer, nothing says which one anything is on
                                        overline={props.projects.several() ? project.computerName : undefined}
                                        overlineIcon={<PaperIcon symbol={project.computerIcon} />}
                                        // as it was last seen: nothing can be asked of it until its computer is back
                                        disabled={held(project)}
                                        interactive={!held(project)}
                                        title={project.name}
                                        subtitle={editedText(project.editedAt, now())}
                                        description={project.loadError ?? undefined}
                                        badge={
                                            <Show when={!held(project)} fallback={<PaperBadge>{project.away ? t("home.unreachable") : t("home.connecting")}</PaperBadge>}>
                                                {project.loadError
                                                    ? <PaperBadge variant="danger">{t("home.notLoaded")}</PaperBadge>
                                                    : !project.enabled ? <PaperBadge variant="monochrome">{t("home.off")}</PaperBadge> : undefined}
                                            </Show>
                                        }
                                        onClick={() => { if (!held(project)) props.onOpen(project); }}
                                        footerLeft={
                                            <label>
                                                <PaperFlex direction="row" align="center" gap="half">
                                                    <PaperToggle
                                                        checked={project.enabled}
                                                        disabled={held(project) || Boolean(project.loadError)}
                                                        aria-label={t("home.autoStartFor", { name: project.name, label: autoStart() })}
                                                        title={project.enabled ? t("home.startsOnEvents") : t("home.noStartOnEvents")}
                                                        onChange={(enabled) => setEnabled(project, enabled)}
                                                    />
                                                    <PaperText preset="hint">{autoStart()}</PaperText>
                                                </PaperFlex>
                                            </label>
                                        }
                                        footerRight={
                                            <PaperButton
                                                icon
                                                variant="text"
                                                disabled={held(project)}
                                                title={t("home.more")}
                                                aria-label={t("home.moreFor", { name: project.name })}
                                                onClick={(e) => {
                                                    setMenuFor(project);
                                                    menu.openBelow(e, { align: "right" });
                                                }}
                                            >
                                                <PaperIcon>more_vert</PaperIcon>
                                            </PaperButton>
                                        }
                                    />
                                )}
                            </For>
                        </PaperMediaCardGroup>
                    </Show>
                </Show>
            </PaperPage>
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <PaperContextMenuItem icon="open_in_new" disabled={menuHeld()} onClick={fromMenu(props.onOpen)}>{t("home.open")}</PaperContextMenuItem>
                <PaperContextMenuItem icon="edit" disabled={menuHeld()} onClick={fromMenu(setRenaming)}>{t("common.rename")}</PaperContextMenuItem>
                <PaperContextMenuItem icon="file_copy" disabled={working() || menuHeld() || Boolean(menuFor()?.loadError)} onClick={fromMenu((p) => void duplicate(p))}>
                    {t("common.makeCopy")}
                </PaperContextMenuItem>
                <PaperSeparator role="separator" />
                <PaperContextMenuItem icon="delete" danger disabled={menuHeld()} onClick={fromMenu(setDeleting)}>{t("common.delete")}</PaperContextMenuItem>
            </PaperContextMenu>
            <NewProjectModal
                open={creating()}
                projects={props.projects}
                runsOn={runsOn}
                onCreate={open}
                onClose={() => setCreating(false)}
            />
            <RenameProjectModal project={renaming()} onRename={props.projects.rename} onClose={() => setRenaming(null)} />
            <DeleteProjectModal project={deleting()} onDelete={props.projects.remove} onClose={() => setDeleting(null)} />
        </PaperFlex>
    );
}
