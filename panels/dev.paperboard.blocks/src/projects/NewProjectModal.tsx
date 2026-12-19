// New project, the same from the home screen and the editor: with one
// computer it is made there at once (startNewProject); with several, this
// dialog asks which one runs it. What fails is a toast over the dialog,
// which stays open to try again.
import { createEffect, createSignal, on } from "solid-js";
import { PaperButton, PaperComputerSelect, PaperFlex, PaperModal, showError } from "@mileniumhq/paperui";
import { t } from "../lang";
import type { createRunsOn, ProjectsState } from "./state";

/**
 * Starts a new project: opens the dialog when there are several computers to
 * choose from, or else makes it on the one there is with `create`, through
 * `run` (which says what failed).
 */
export function startNewProject(options: {
    projects: ProjectsState;
    runsOn: ReturnType<typeof createRunsOn>;
    open: () => void;
    create: (computer: string) => Promise<unknown>;
    run: (failed: string, work: () => Promise<void>) => unknown;
}): void {
    if (options.projects.several()) return options.open();
    void options.run(t("newProject.failed"), async () => {
        const computer = options.runsOn.runsOn();
        if (computer === undefined) throw new Error(t("newProject.noComputer"));
        await options.create(computer);
    });
}

export function NewProjectModal(props: {
    open: boolean;
    projects: ProjectsState;
    /** the computer it runs on */
    runsOn: ReturnType<typeof createRunsOn>;
    /** makes the project there */
    onCreate: (computer: string) => Promise<unknown>;
    onClose: () => void;
}) {
    const [busy, setBusy] = createSignal(false);
    createEffect(on(() => props.open, (open) => {
        if (!open) return;
        props.runsOn.choose(null);
        setBusy(false);
    }));

    const submit = async () => {
        if (busy()) return;
        setBusy(true);
        try {
            const computer = props.runsOn.runsOn();
            if (computer === undefined) throw new Error(t("newProject.noComputer"));
            await props.onCreate(computer);
            props.onClose();
        } catch (err) {
            showError(t("newProject.failed"), err);
        } finally {
            setBusy(false);
        }
    };

    return (
        <PaperModal
            open={props.open}
            onClose={props.onClose}
            title={t("newProject.title")}
            size="small"
            footer={
                <PaperFlex direction="row" gap="half" justify="end" fullWidth>
                    <PaperButton variant="text" onClick={props.onClose}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="success" disabled={busy() || props.runsOn.runsOn() === undefined} onClick={() => void submit()}>{t("newProject.create")}</PaperButton>
                </PaperFlex>
            }
        >
            <PaperComputerSelect fullWidth label={t("newProject.runsOn")} computers={props.projects.computers()} value={props.runsOn.runsOn()} disabled={busy()} onValueChange={props.runsOn.choose} />
        </PaperModal>
    );
}
