// Blocks opens on its projects, like a documents app; opening one shows its
// editor. A project deleted or gone while it is open returns here.
//
// The workspace needs a computer's screen. On a phone the panel says so
// instead of drawing an editor that can't be used; the flows keep running
// in the service.
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js";
import { PAPER_PANEL_COMPACT_WIDTH, PaperComputerAway, PaperEmptyState, PaperFlex, computerAway, sameData } from "@mileniumhq/paperui";
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import Editor from "./Editor";
import ProjectsHome from "./projects/ProjectsHome";
import { createProjects, type PlacedProject } from "./projects/state";
import { PANEL_NAME } from "./panel";

export default function App() {
    const query = window.matchMedia(`(max-width: ${PAPER_PANEL_COMPACT_WIDTH - 1}px)`);
    const [narrow, setNarrow] = createSignal(query.matches);
    const change = () => setNarrow(query.matches);
    query.addEventListener("change", change);
    onCleanup(() => query.removeEventListener("change", change));
    return (
        <Show when={!narrow()} fallback={
            // an editor closed as the window narrowed: an edit it sent that didn't save is its toast, which stays
            <PaperFlex direction="column" fullWidth fullHeight align="center" justify="center" gap="full" padding="double">
                <PaperEmptyState
                    icon="phonelink_off"
                    title="Blocks isn't on phones yet"
                    description="Open Blocks on a computer to build and edit flows. Your flows keep running."
                />
            </PaperFlex>
        }>
            <Projects />
        </Show>
    );
}

function Projects() {
    const projects = createProjects();
    // the project as it was opened: one just made or copied is open before
    // the service's list, which arrives a moment later, shows it
    const [opened, setOpened] = createSignal<PlacedProject | null>(null);
    // whether the open project has been in the list, so that leaving it
    // means it was deleted rather than not announced yet
    let listed = false;
    const open = (project: PlacedProject) => {
        listed = false;
        setOpened(project);
    };

    // whether the open project is in the list: null while none is open
    const inList = () => {
        const project = opened();
        if (!project) return null;
        if (projects.find(project.key)) return true;
        // a service that is starting, or couldn't read its projects, lists none of them
        const state = projects.computer(project.computer)?.state;
        return state !== undefined && (!state.loaded || state.projectsError !== null);
    };
    createEffect(
        on([opened, inList], ([, present]) => {
            if (present) listed = true;
            else if (present === false && listed) setOpened(null);
        }),
    );

    // the open editor's own way out, which asks about what isn't saved
    let leave = () => {};
    // its computer is away: the canvas stays as it was last seen, and nothing in it can be pressed
    const why = createMemo(() => {
        const project = opened();
        return project ? computerAway(projects.computer(project.computer), PANEL_NAME) : null;
    }, null, { equals: sameData });

    return (
        <Show when={opened()?.key} keyed fallback={<ProjectsHome projects={projects} onOpen={open} />}>
            {(key) => (
                <PaperComputerAway why={why()} leave={{ label: "All projects", onClick: () => leave() }}>
                    <Editor project={createMemo<PlacedProject>((last) => projects.find(key) ?? last, opened()!)} projects={projects} onLeaveAway={(way) => (leave = way)} onHome={() => setOpened(null)} onOpen={open} />
                </PaperComputerAway>
            )}
        </Show>
    );
}
