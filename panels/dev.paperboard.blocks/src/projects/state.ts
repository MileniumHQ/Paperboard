// The projects of every paired computer, as one list, and the changes a
// person makes to one. Each is changed on the computer it is on, whose service
// writes it and announces it.
import { createComputed, createMemo, createSignal, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { ComputerIcon, PanelComputer } from "@mileniumhq/paperapi";
import { computerAway } from "@mileniumhq/paperui";
import { createStateSignal } from "@mileniumhq/paperui/headless";
import { blocksEverywhere, blocksOn } from "../bridge";
import { t } from "../lang";
import { PANEL_NAME, type PanelState, type ProjectSummary, type SavedFlows } from "../panel";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

export type BlocksComputer = PanelComputer<PanelState>;

/** Which project, on which computer. */
export interface ProjectRef {
    id: string;
    computer: string;
}

/** A project and the computer it runs on. */
export interface PlacedProject extends ProjectSummary, ProjectRef {
    /** what it is known by here: its computer and its id */
    key: string;
    computerName: string;
    computerIcon: ComputerIcon;
    /** its computer can't be asked: what is shown of it is what was last seen */
    away: boolean;
    /** what is shown of it was last seen, and its computer hasn't said it is so (yet): nothing can be asked of it */
    unconfirmed: boolean;
}

export const keyOf = ({ id, computer }: ProjectRef): string => `${computer}/${id}`;

export type ProjectsState = ReturnType<typeof createProjects>;

export function createProjects() {
    const all = blocksEverywhere();
    onCleanup(all.dispose);
    const [computers, setComputers] = createStateSignal<readonly BlocksComputer[]>(all.computers());
    all.subscribe((next) => setComputers(next));
    // the list of computers is in, and this one answered or said why it can't
    const [listed, setListed] = createSignal(false);
    const heard = () => setListed(true);
    all.ready().then(heard, heard); // quiet: the computer's own entry says why
    const placed = (project: ProjectSummary, computer: BlocksComputer): PlacedProject => ({
        // the store's own: it changes its rows in place, and this is everyone's
        ...structuredClone(project),
        key: keyOf({ id: project.id, computer: computer.id }),
        computer: computer.id,
        computerName: computer.name,
        computerIcon: computer.icon,
        away: computerAway(computer, PANEL_NAME) !== null,
        unconfirmed: computer.stale,
    });
    // reconciled by key, so a project keeps its object across announcements and
    // its card stays mounted: a remounted switch would skip its slide
    const [state, setState] = createStore<{ projects: PlacedProject[] }>({ projects: [] });
    createComputed(() => {
        const next = computers().flatMap((computer) =>
            (computer.state?.projectsError ? [] : computer.state?.projects ?? []).map((project) => placed(project, computer)),
        );
        // the most recently edited first, wherever it is
        setState("projects", reconcile(next.sort((a, b) => b.editedAt - a.editedAt), { key: "key" }));
    });
    const computer = (id: string) => computers().find((c) => c.id === id);
    /** what a call just answered with, before the list shows it */
    const at = (id: string, summary: ProjectSummary): PlacedProject => {
        const on = computer(id);
        if (!on) throw new Error(t("projects.computerGone"));
        return placed(summary, on);
    };

    return {
        computers,
        computer,
        several: createMemo(() => computers().length > 1),
        /** every computer's projects are read, or it's known why not; or some projects are known */
        loaded: createMemo(() => {
            if (state.projects.length) return true;
            return listed() && computers().every((c) => c.error !== undefined || c.state?.loaded || (c.status !== "connected" && c.status !== "connecting"));
        }),
        list: () => state.projects,
        find: (key: string): PlacedProject | undefined => state.projects.find((p) => p.key === key),
        /** `flows`: what it starts with, as a template gives it */
        create: async (on: string, name?: string, flows?: SavedFlows) => at(on, await blocksOn(on).calls.createProject({ name, flows })),
        rename: ({ id, computer }: ProjectRef, name: string) => blocksOn(computer).calls.updateProject({ project: id, name }),
        setEnabled: ({ id, computer }: ProjectRef, enabled: boolean) => blocksOn(computer).calls.updateProject({ project: id, enabled }),
        /** a copy beside it, on the same computer */
        duplicate: async ({ id, computer: on }: ProjectRef) => at(on, await blocksOn(on).calls.duplicateProject({ project: id })),
        remove: ({ id, computer }: ProjectRef) => blocksOn(computer).calls.deleteProject({ project: id }),
        /** asks a service to read its projects again, after they couldn't be read */
        readAgain: (computer: string) => blocksOn(computer).calls.readProjects(),
    };
}

/** The computer a new project runs on: the chosen one, `preferred` or else this one, or the first that answers. */
export function createRunsOn(projects: ProjectsState, preferred: () => string | undefined = () => undefined) {
    const [chosen, choose] = createStateSignal<string | null>(null);
    const runsOn = createMemo(() => {
        const able = projects.computers().filter((computer) => computer.status === "connected" && computer.state?.loaded && !computer.state.projectsError);
        return (able.find(({ id }) => id === chosen()) ?? able.find(({ id }) => id === preferred()) ?? able.find(({ isThis }) => isThis) ?? able[0])?.id;
    });
    return { runsOn, choose };
}

/** A project's switch, shown beside it: on, its flows start on their events. */
export const autoStart = () => t("projects.autoStart");

/** What a project's switch that didn't move says, by where it was going. */
export const switchFailed = (enabled: boolean) => (enabled ? t("projects.turnOnFailed") : t("projects.turnOffFailed"));

/** "Edited 5 minutes ago", as the home screen says it. */
export function editedText(at: number, now = Date.now()): string {
    if (!at) return t("projects.neverEdited");
    const minutes = Math.round((now - at) / 60_000);
    if (minutes < 1) return t("projects.editedNow");
    if (minutes < 60) return t("projects.editedMinutes", { count: minutes });
    const hours = Math.round(minutes / 60);
    if (hours < 24) return t("projects.editedHours", { count: hours });
    const date = new Date(at);
    const sameYear = date.getFullYear() === new Date(now).getFullYear();
    return t("projects.editedOn", { date: date.toLocaleDateString(currentLanguage(), { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }) });
}
