// Renaming and deleting a project, the same from the home screen and the
// editor. What failed is a toast over the dialog, which stays open to try again.
import { createEffect, createMemo, createSignal, on } from "solid-js";
import { PaperButton, PaperFlex, PaperInput, PaperModal, PaperText, showError } from "@mileniumhq/paperui";
import { MAX_PROJECT_NAME } from "../lib/projects";
import { t } from "../lang";
import type { PlacedProject } from "./state";


/** The project's name in the editor's top bar, renamed in place: Enter or
 * leaving the field saves it, Escape puts it back. A name the service
 * refuses goes back too, and the reason goes to `onFailed`. */
export function ProjectNameField(props: {
    name: string;
    onRename: (name: string) => Promise<unknown>;
    onFailed: (err: unknown) => void;
}) {
    const [draft, setDraft] = createSignal(props.name);
    const [editing, setEditing] = createSignal(false);
    // a name announced while nobody is typing is the one to show
    createEffect(on(() => props.name, (name) => {
        if (!editing()) setDraft(name);
    }));
    const commit = async () => {
        if (!editing()) return;
        const name = draft().trim();
        setEditing(false);
        if (!name || name === props.name) {
            setDraft(props.name);
            return;
        }
        try {
            await props.onRename(name);
        } catch (err) {
            setDraft(props.name);
            props.onFailed(err);
        }
    };
    return (
        <PaperInput
            size="small"
            aria-label={t("projectDialogs.nameLabel")}
            title={t("common.rename")}
            maxLength={MAX_PROJECT_NAME}
            value={draft()}
            onFocus={() => setEditing(true)}
            onInput={(e) => {
                setEditing(true);
                setDraft(e.currentTarget.value);
            }}
            onBlur={() => void commit()}
            onKeyDown={(e) => {
                if (e.key === "Enter") {
                    void commit();
                    e.currentTarget.blur();
                } else if (e.key === "Escape") {
                    setEditing(false);
                    setDraft(props.name);
                    e.currentTarget.blur();
                }
            }}
        />
    );
}

export function RenameProjectModal(props: {
    /** the project being renamed; closed when null */
    project: PlacedProject | null;
    onRename: (project: PlacedProject, name: string) => Promise<unknown>;
    onClose: () => void;
}) {
    const [name, setName] = createSignal("");
    const [busy, setBusy] = createSignal(false);
    // a fresh form each time the dialog opens for a project; the list changing
    // under it (a new announcement) never resets what was typed or a request in flight.
    // The key is a memo: `on` runs again whenever its source is recomputed, and the
    // project prop is recomputed with every announcement of the list
    const openFor = createMemo(() => props.project?.key);
    createEffect(on(openFor, (key) => {
        if (!key) return;
        setName(props.project!.name);
        setBusy(false);
    }));
    const submit = async () => {
        const project = props.project;
        if (!project || busy()) return;
        setBusy(true);
        try {
            await props.onRename(project, name());
            props.onClose();
        } catch (err) {
            showError(t("projectDialogs.renameFailed"), err);
        } finally {
            setBusy(false);
        }
    };
    return (
        <PaperModal
            open={Boolean(props.project)}
            onClose={props.onClose}
            title={t("projectDialogs.renameTitle")}
            size="small"
            footer={
                <PaperFlex direction="row" gap="half" justify="end" fullWidth>
                    <PaperButton variant="text" onClick={props.onClose}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="primary" disabled={busy() || !name().trim()} onClick={() => void submit()}>{t("common.rename")}</PaperButton>
                </PaperFlex>
            }
        >
            <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
                <PaperFlex direction="column" gap="half">
                    <PaperInput
                        fullWidth
                        autofocus
                        label={t("projectDialogs.nameLabel")}
                        maxLength={MAX_PROJECT_NAME}
                        value={name()}
                        onInput={(e) => setName(e.currentTarget.value)}
                    />
                </PaperFlex>
            </form>
        </PaperModal>
    );
}

export function DeleteProjectModal(props: {
    project: PlacedProject | null;
    onDelete: (project: PlacedProject) => Promise<unknown>;
    onClose: () => void;
}) {
    const [busy, setBusy] = createSignal(false);
    // what the delete takes with the project: its flows, when it has any
    const deleteText = () => {
        const name = props.project?.name ?? "";
        const count = props.project?.flowCount ?? 0;
        return count === 0 ? t("projectDialogs.deleteEmpty", { name }) : t("projectDialogs.deleteWithFlows", { name, count });
    };
    const confirm = async () => {
        const project = props.project;
        if (!project || busy()) return;
        setBusy(true);
        try {
            await props.onDelete(project);
            props.onClose();
        } catch (err) {
            showError(t("projectDialogs.deleteFailed"), err);
        } finally {
            setBusy(false);
        }
    };
    return (
        <PaperModal
            open={Boolean(props.project)}
            onClose={props.onClose}
            title={t("projectDialogs.deleteTitle")}
            size="small"
            footer={
                <PaperFlex direction="row" gap="half" justify="end" fullWidth>
                    <PaperButton variant="text" onClick={props.onClose}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="danger" disabled={busy()} onClick={() => void confirm()}>{t("common.delete")}</PaperButton>
                </PaperFlex>
            }
        >
            <PaperFlex direction="column" gap="half">
                <PaperText preset="text">
                    {deleteText()}
                </PaperText>
            </PaperFlex>
        </PaperModal>
    );
}
