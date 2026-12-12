// New project, the same from the home screen and the editor: an empty
// canvas, or one of the templates. Blocks' own are there at once; a panel's
// shows once the registry is read, and says what it needs while it can't be
// made. What fails is a toast over the dialog, which stays open to try again.
import { createEffect, createMemo, createSignal, Index, on, Show } from "solid-js";
import { PaperButton, PaperComputerSelect, PaperError, PaperFlex, PaperModal, PaperSelector, PaperSelectorItem, createRead, showError } from "@mileniumhq/paperui";
import { onComputer, panelsApi } from "@mileniumhq/paperapi";
import { ownTemplates, readChoices, registeredTemplate, type Template } from "../templates";
import type { SavedFlows } from "../panel";
import { t } from "../lang";
import type { createRunsOn, ProjectsState } from "./state";

const EMPTY = "empty";

export function NewProjectModal(props: {
    open: boolean;
    projects: ProjectsState;
    /** the computer it runs on */
    runsOn: ReturnType<typeof createRunsOn>;
    /** makes the project there: a template's name and flows, or none for an empty one */
    onCreate: (computer: string, made: { name?: string; flows?: SavedFlows }) => Promise<unknown>;
    onClose: () => void;
}) {
    const [chosen, setChosen] = createSignal(EMPTY);
    const [busy, setBusy] = createSignal(false);
    // what the computer's registry offers, read each time the dialog opens or another is chosen: a template needs its panels there
    const registry = createRead(
        async (computer: string) => {
            const { blocks } = onComputer(computer);
            const [entries, projects, templates, panels] = await Promise.all([blocks.list(), blocks.projects(), blocks.templates(), panelsApi.list(computer)]);
            const panelNames = Object.fromEntries(panels.map((p) => [p.id, p.name]));
            return { entries, projects, templates, panelNames, choices: await readChoices(templates, (typeRef) => blocks.typeChoices(typeRef)) };
        },
        { source: () => (props.open ? props.runsOn.runsOn() : undefined) },
    );
    const templates = createMemo((): Template[] => {
        const answer = registry.value();
        return [...ownTemplates(), ...(answer?.templates.map((info) => registeredTemplate(info, answer)) ?? [])];
    });
    createEffect(on(() => props.open, (open) => {
        if (!open) return;
        setChosen(EMPTY);
        props.runsOn.choose(null);
        setBusy(false);
    }));
    // a template of a panel the chosen computer doesn't have can't stay chosen
    createEffect(on(templates, (offered) => {
        if (!offered.some((template) => template.key === chosen())) setChosen(EMPTY);
    }));

    const submit = async () => {
        if (busy()) return;
        setBusy(true);
        try {
            const id = chosen();
            const computer = props.runsOn.runsOn();
            if (computer === undefined) throw new Error(t("newProject.noComputer"));
            if (id === EMPTY) await props.onCreate(computer, {});
            else {
                const template = templates().find((template) => template.key === id);
                if (!template) throw new Error(t("newProject.templateGone"));
                const made = template.build();
                if ("unavailable" in made) throw new Error(made.unavailable);
                await props.onCreate(computer, { name: template.name, flows: made.flows });
            }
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
            size="medium"
            footer={
                <PaperFlex direction="row" gap="half" justify="end" fullWidth>
                    <PaperButton variant="text" onClick={props.onClose}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="success" disabled={busy() || props.runsOn.runsOn() === undefined} onClick={() => void submit()}>{t("newProject.create")}</PaperButton>
                </PaperFlex>
            }
        >
            <PaperFlex direction="column" gap="full">
                <PaperComputerSelect fullWidth label={t("newProject.runsOn")} computers={props.projects.computers()} value={props.runsOn.runsOn()} disabled={busy()} onValueChange={props.runsOn.choose} />
                <PaperSelector name="blocks-new-project" value={chosen()} onValueChange={(value) => setChosen(String(value))}>
                    <PaperSelectorItem value={EMPTY} icon="extension" description={t("newProject.emptyDescription")}>{t("newProject.empty")}</PaperSelectorItem>
                    <Index each={templates()}>
                        {(template) => {
                            // built once per answer of the registry, not once per read of it
                            const why = createMemo(() => {
                                const made = template().build();
                                return "unavailable" in made ? made.unavailable : null;
                            });
                            return (
                                <PaperSelectorItem value={template().key} icon={template().icon} description={why() ?? template().description} disabled={why() !== null}>
                                    {template().name}
                                </PaperSelectorItem>
                            );
                        }}
                    </Index>
                </PaperSelector>
                <Show when={registry.error()}>
                    {(err) => (
                        <PaperError
                            title={t("newProject.templatesFailed")}
                            error={err()}
                            action={{ label: t("common.tryAgain"), disabled: registry.loading(), onClick: () => void registry.reload() }}
                        />
                    )}
                </Show>
            </PaperFlex>
        </PaperModal>
    );
}
