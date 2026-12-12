// The Blocks panel's own blocks, so a flow can drive the projects beside it:
// list, create, rename, duplicate and delete them, switch their flows on and
// off, run and stop them, and hear when one of their flows fails. The service
// hands in what each block does.
import type { BlockSet, BlocksHandle } from "@mileniumhq/paperapi";
import type { ProjectSummary } from "./panel";
import { t } from "./lang";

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

export function blocksPanelBlocks(host: BlocksPanelHost): BlockSet {
    const category = t("panelBlocks.category");
    return {
        categories: [{ name: category, icon: "account_tree" }],
        types: [
            {
                id: "project",
                name: t("panelBlocks.project.name"),
                icon: "extension",
                description: t("panelBlocks.project.description"),
                base: "text",
                choices: () => host.projects().map((id) => ({ label: host.project(id).name, value: id })),
                fields: {
                    name: { type: "text", name: t("panelBlocks.inputs.name"), resolve: (id: string) => host.project(id).name },
                    on: { type: "boolean", name: t("panelBlocks.project.autoStartName"), description: t("panelBlocks.project.autoStartDescription"), resolve: (id: string) => host.project(id).enabled },
                    running: { type: "boolean", name: t("panelBlocks.project.runningName"), description: t("panelBlocks.project.runningDescription"), resolve: (id: string) => host.runningCount(host.project(id).id) > 0 },
                    flows: { type: "number", name: t("panelBlocks.project.flowsName"), description: t("panelBlocks.project.flowsDescription"), resolve: (id: string) => host.project(id).flowCount },
                },
            },
        ],
        values: [
            {
                id: "projects",
                name: t("panelBlocks.projects.name"),
                category,
                icon: "extension",
                description: t("panelBlocks.projects.description"),
                type: "list<project>",
                changes: true,
                read: () => host.projects(),
            },
        ],
        commands: [
            {
                id: "create-project",
                name: t("panelBlocks.create.name"),
                category,
                icon: "add",
                description: t("panelBlocks.create.description"),
                text: t("panelBlocks.create.text"),
                inputs: { name: { type: "text", name: t("panelBlocks.inputs.name"), optional: true } },
                output: "project",
                outputName: t("panelBlocks.create.outputName"),
                run: ({ name }: { name?: string }) => host.create(name ?? ""),
            },
            {
                id: "rename-project",
                name: t("panelBlocks.rename.name"),
                category,
                icon: "edit",
                description: t("panelBlocks.rename.description"),
                text: t("panelBlocks.rename.text"),
                inputs: { project: { type: "project", name: t("panelBlocks.project.name") }, name: { type: "text", name: t("panelBlocks.rename.newName") } },
                run: ({ project, name }: { project: string; name: string }) => host.rename(project, name),
            },
            {
                id: "duplicate-project",
                name: t("panelBlocks.duplicate.name"),
                category,
                icon: "content_copy",
                description: t("panelBlocks.duplicate.description"),
                text: t("panelBlocks.duplicate.text"),
                inputs: { project: { type: "project", name: t("panelBlocks.project.name") } },
                output: "project",
                outputName: t("panelBlocks.duplicate.outputName"),
                run: ({ project }: { project: string }) => host.duplicate(project),
            },
            {
                id: "delete-project",
                name: t("panelBlocks.delete.name"),
                category,
                icon: "delete",
                description: t("panelBlocks.delete.description"),
                text: t("panelBlocks.delete.text"),
                dangerous: true,
                inputs: { project: { type: "project", name: t("panelBlocks.project.name") } },
                run: ({ project }: { project: string }) => host.delete(project),
            },
            {
                id: "turn-on-project",
                name: t("panelBlocks.turnOn.name"),
                category,
                icon: "toggle_on",
                description: t("panelBlocks.turnOn.description"),
                text: t("panelBlocks.turnOn.text"),
                inputs: { project: { type: "project", name: t("panelBlocks.project.name") } },
                run: ({ project }: { project: string }) => host.setEnabled(project, true),
            },
            {
                id: "turn-off-project",
                name: t("panelBlocks.turnOff.name"),
                category,
                icon: "toggle_off",
                description: t("panelBlocks.turnOff.description"),
                text: t("panelBlocks.turnOff.text"),
                inputs: { project: { type: "project", name: t("panelBlocks.project.name") } },
                run: ({ project }: { project: string }) => host.setEnabled(project, false),
            },
            {
                id: "run-project",
                name: t("panelBlocks.run.name"),
                category,
                icon: "play_arrow",
                description: t("panelBlocks.run.description"),
                text: t("panelBlocks.run.text"),
                inputs: { project: { type: "project", name: t("panelBlocks.project.name") } },
                output: "number",
                outputName: t("panelBlocks.run.outputName"),
                run: ({ project }: { project: string }) => host.run(project),
            },
            {
                id: "stop-project",
                name: t("panelBlocks.stop.name"),
                category,
                icon: "stop",
                description: t("panelBlocks.stop.description"),
                text: t("panelBlocks.stop.text"),
                inputs: { project: { type: "project", name: t("panelBlocks.project.name") } },
                output: "number",
                outputName: t("panelBlocks.stop.outputName"),
                run: ({ project }: { project: string }) => host.stop(project),
            },
        ],
        events: [
            {
                id: FLOW_FAILED_EVENT,
                name: t("panelBlocks.failed.name"),
                category,
                icon: "error",
                description: t("panelBlocks.failed.description"),
                text: t("panelBlocks.failed.text"),
                inputs: { project: { type: "project", name: t("panelBlocks.project.name"), optional: true } },
                filters: { project: "project" },
                values: {
                    project: { type: "project", name: t("panelBlocks.failed.projectName") },
                    error: { type: "text", name: t("panelBlocks.failed.errorName"), description: t("panelBlocks.failed.errorDescription") },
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

    /** `set` builds the blocks, again when the language changes */
    async register(set: () => BlockSet, projects: string[]): Promise<void> {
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
