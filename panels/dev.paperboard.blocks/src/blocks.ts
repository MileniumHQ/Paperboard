// The Blocks panel's own blocks, so a flow can drive the projects beside it:
// list, create, rename, duplicate and delete them, switch their flows on and
// off, run and stop them, and hear when one of their flows fails. The service
// hands in what each block does.
import type { BlockSet, BlocksHandle } from "@mileniumhq/paperapi";
import type { ProjectSummary } from "./panel";

/** What the blocks do, as the service does it. */
export interface BlocksPanelHost {
    /** the projects' ids, the most recently edited first */
    projects(): string[];
    /** throws for a project that doesn't exist */
    project(id: string): ProjectSummary;
    /** how many of the project's flows are running now */
    runningCount(id: string): number;
    setEnabled(id: string, enabled: boolean): Promise<void>;
    /** starts the project's "When Run is clicked" flows; how many started */
    run(id: string): number;
    /** stops the project's runs; how many were stopped */
    stop(id: string): number;
    /** a new, empty project; its id */
    create(name: string): Promise<string>;
    rename(id: string, name: string): Promise<void>;
    /** a copy of the project and its flows; the copy's id */
    duplicate(id: string): Promise<string>;
    /** deletes the project, its flows and its Data */
    delete(id: string): Promise<void>;
}

export const FLOW_FAILED_EVENT = "flow-failed";
const CATEGORY = "Projects";

export function blocksPanelBlocks(host: BlocksPanelHost): BlockSet {
    return {
        categories: [{ name: CATEGORY, icon: "account_tree" }],
        types: [
            {
                id: "project",
                name: "Project",
                icon: "extension",
                description: "A Blocks project, and the flows in it",
                base: "text",
                choices: () => host.projects().map((id) => ({ label: host.project(id).name, value: id })),
                fields: {
                    name: { type: "text", name: "Name", resolve: (id: string) => host.project(id).name },
                    on: { type: "boolean", name: "Auto-Start Is On", description: "Its flows start when their events happen", resolve: (id: string) => host.project(id).enabled },
                    running: { type: "boolean", name: "Is Running", description: "One of its flows is running now", resolve: (id: string) => host.runningCount(host.project(id).id) > 0 },
                    flows: { type: "number", name: "Number of Flows", description: "How many flows it has", resolve: (id: string) => host.project(id).flowCount },
                },
            },
        ],
        values: [
            {
                id: "projects",
                name: "Projects",
                category: CATEGORY,
                icon: "extension",
                description: "Every Blocks project, the most recently edited first",
                type: "list<project>",
                changes: true,
                read: () => host.projects(),
            },
        ],
        commands: [
            {
                id: "create-project",
                name: "Create Project",
                category: CATEGORY,
                icon: "add",
                description: "A new, empty project, switched on",
                text: "Create project {name}",
                inputs: { name: { type: "text", name: "Name", optional: true } },
                output: "project",
                outputName: "Project",
                run: ({ name }: { name?: string }) => host.create(name ?? ""),
            },
            {
                id: "rename-project",
                name: "Rename Project",
                category: CATEGORY,
                icon: "edit",
                description: "Gives the project a new name",
                text: "Rename project {project} to {name}",
                inputs: { project: { type: "project", name: "Project" }, name: { type: "text", name: "New Name" } },
                run: ({ project, name }: { project: string; name: string }) => host.rename(project, name),
            },
            {
                id: "duplicate-project",
                name: "Duplicate Project",
                category: CATEGORY,
                icon: "content_copy",
                description: 'A copy of the project and its flows, named "Copy of …"',
                text: "Duplicate project {project}",
                inputs: { project: { type: "project", name: "Project" } },
                output: "project",
                outputName: "Project Copy",
                run: ({ project }: { project: string }) => host.duplicate(project),
            },
            {
                id: "delete-project",
                name: "Delete Project",
                category: CATEGORY,
                icon: "delete",
                description: "Deletes the project, its flows and its Data, and stops its runs",
                text: "Delete project {project}",
                dangerous: true,
                inputs: { project: { type: "project", name: "Project" } },
                run: ({ project }: { project: string }) => host.delete(project),
            },
            {
                id: "turn-on-project",
                name: "Turn On Auto-Start",
                category: CATEGORY,
                icon: "toggle_on",
                description: "Its flows start when their events happen, as the switch on its card does",
                text: "Turn on Auto-start for {project}",
                inputs: { project: { type: "project", name: "Project" } },
                run: ({ project }: { project: string }) => host.setEnabled(project, true),
            },
            {
                id: "turn-off-project",
                name: "Turn Off Auto-Start",
                category: CATEGORY,
                icon: "toggle_off",
                description: "Its flows stop listening for events; runs already going carry on",
                text: "Turn off Auto-start for {project}",
                inputs: { project: { type: "project", name: "Project" } },
                run: ({ project }: { project: string }) => host.setEnabled(project, false),
            },
            {
                id: "run-project",
                name: "Run Project",
                category: CATEGORY,
                icon: "play_arrow",
                description: 'Starts its "When Run is clicked" flows (or with none, its schedules\' flows once), as its Run button does, and gives how many started',
                text: "Run project {project}",
                inputs: { project: { type: "project", name: "Project" } },
                output: "number",
                outputName: "Flows Started",
                run: ({ project }: { project: string }) => host.run(project),
            },
            {
                id: "stop-project",
                name: "Stop Project",
                category: CATEGORY,
                icon: "stop",
                description: "Stops every run of its flows, and gives how many were stopped",
                text: "Stop project {project}",
                inputs: { project: { type: "project", name: "Project" } },
                output: "number",
                outputName: "Runs Stopped",
                run: ({ project }: { project: string }) => host.stop(project),
            },
        ],
        events: [
            {
                id: FLOW_FAILED_EVENT,
                name: "When a Flow Fails",
                category: CATEGORY,
                icon: "error",
                description: "Fires when a flow stops on an error. A flow started from this block that fails doesn't fire it again",
                text: "When a flow in {project} fails",
                inputs: { project: { type: "project", name: "Project", optional: true } },
                filters: { project: "project" },
                values: {
                    project: { type: "project", name: "Failed Flow's Project" },
                    error: { type: "text", name: "Error Message", description: "What went wrong, as the console says it" },
                },
            },
        ],
    };
}

/**
 * Tells the registry what happened, once the blocks are registered: the
 * project list only when its ids changed. Each announcement rejects with
 * why it didn't reach the registry, for the service to say.
 */
export class BlocksAnnouncer {
    private registered = false;
    // the ids the registry has heard: only an announcement that reached it moves this
    private heard = "";
    // the newest announcement: an older one's answer is dropped
    private latest = 0;

    constructor(private readonly handle: BlocksHandle) {}

    async register(set: BlockSet, projects: string[]): Promise<void> {
        await this.handle.register(set);
        this.heard = JSON.stringify(projects);
        this.registered = true;
    }

    /**
     * Resolves true once the registry knows these ids (also when it knew them
     * already), false when a newer announcement answers for it instead.
     * Rejects when this, the newest, didn't reach the registry.
     */
    async projects(ids: string[]): Promise<boolean> {
        const turn = ++this.latest;
        const key = JSON.stringify(ids);
        if (!this.registered || key === this.heard) return true;
        try {
            await this.handle.changed("projects");
        } catch (err) {
            if (turn !== this.latest) return false;
            throw err;
        }
        if (turn !== this.latest) return false;
        this.heard = key;
        return true;
    }

    async failed(project: string, error: string): Promise<void> {
        if (!this.registered) return;
        await this.handle.fire(FLOW_FAILED_EVENT, { project, error });
    }
}
