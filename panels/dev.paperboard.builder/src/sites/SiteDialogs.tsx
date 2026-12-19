// Making, renaming and deleting a site. What fails is a toast over the
// dialog, which stays open with what was typed to try again.
import { createEffect, createMemo, createSignal, on } from "solid-js";
import { PaperButton, PaperComputerSelect, PaperFlex, PaperInput, PaperModal, PaperText, showError } from "@mileniumhq/paperui";
import { createLatest } from "@mileniumhq/paperui/headless";
import { MAX_SITE_NAME } from "../lib/contract";
import { t } from "../lang";
import type { createRunsOn, PlacedSite, SitesState } from "./state";

/**
 * A dialog's busy flag, a submit that holds it and toasts what failed, and
 * `dismiss`, which closes the dialog. The dialog closes once `work` is done,
 * unless it was dismissed first: then the answer, coming late, neither
 * closes the dialog opened since nor acts (`current` says so to `work`).
 */
function createSubmit(failed: () => string, close: () => void) {
    const [busy, setBusy] = createSignal(false);
    const latest = createLatest();
    const dismiss = () => {
        latest.cancel();
        setBusy(false);
        close();
    };
    const submit = async (work: (current: () => boolean) => Promise<unknown>) => {
        if (busy()) return;
        const current = latest();
        setBusy(true);
        try {
            await work(current);
            if (current()) close();
        } catch (err) {
            showError(failed(), err);
        } finally {
            if (current()) setBusy(false);
        }
    };
    return { busy, submit, dismiss };
}

function NameField(props: { value: string; onInput: (value: string) => void; disabled?: boolean }) {
    return (
        <PaperInput
            fullWidth
            autofocus
            label={t("sites.name")}
            maxLength={MAX_SITE_NAME}
            disabled={props.disabled}
            value={props.value}
            onInput={(e) => props.onInput(e.currentTarget.value)}
        />
    );
}

export function NewSiteModal(props: {
    open: boolean;
    sites: SitesState;
    /** the computer it is made on */
    runsOn: ReturnType<typeof createRunsOn>;
    onCreated: (site: PlacedSite) => void;
    onClose: () => void;
}) {
    const [name, setName] = createSignal("");
    const { busy, submit, dismiss } = createSubmit(() => t("sites.createFailed"), () => props.onClose());
    createEffect(
        on(
            () => props.open,
            (open) => {
                if (!open) return;
                setName("");
                props.runsOn.choose(null);
            },
        ),
    );
    const canCreate = () => !busy() && name().trim() !== "" && props.runsOn.runsOn() !== undefined;
    const create = () => {
        if (!canCreate()) return;
        void submit(async (current) => {
            const computer = props.runsOn.runsOn();
            if (computer === undefined) throw new Error(t("sites.noComputer"));
            const site = await props.sites.create(computer, name().trim());
            if (current()) props.onCreated(site);
        });
    };
    return (
        <PaperModal
            open={props.open}
            onClose={dismiss}
            title={t("home.newSite")}
            size="small"
            footer={
                <PaperFlex direction="row" gap="half" justify="end" fullWidth>
                    <PaperButton variant="text" onClick={dismiss}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="success" disabled={!canCreate()} onClick={create}>{t("sites.create")}</PaperButton>
                </PaperFlex>
            }
        >
            <form onSubmit={(e) => { e.preventDefault(); create(); }}>
                <PaperFlex direction="column" gap="full">
                    <NameField value={name()} onInput={setName} disabled={busy()} />
                    <PaperComputerSelect fullWidth label={t("sites.runsOn")} computers={props.sites.computers()} value={props.runsOn.runsOn()} disabled={busy()} onValueChange={props.runsOn.choose} />
                </PaperFlex>
            </form>
        </PaperModal>
    );
}

export function RenameSiteModal(props: {
    /** the site being renamed; closed when null */
    site: PlacedSite | null;
    onRename: (site: PlacedSite, name: string) => Promise<unknown>;
    onClose: () => void;
}) {
    const [name, setName] = createSignal("");
    const { busy, submit, dismiss } = createSubmit(() => t("sites.renameFailed"), () => props.onClose());
    // a fresh form each time it opens for a site; the list announcing again never resets what was typed
    const openFor = createMemo(() => props.site?.key);
    createEffect(on(openFor, (key) => key && setName(props.site!.name)));
    const canSave = () => !busy() && name().trim() !== "";
    const save = () => {
        const site = props.site;
        if (site && canSave()) void submit(() => props.onRename(site, name().trim()));
    };
    return (
        <PaperModal
            open={Boolean(props.site)}
            onClose={dismiss}
            title={t("sites.rename")}
            size="small"
            footer={
                <PaperFlex direction="row" gap="half" justify="end" fullWidth>
                    <PaperButton variant="text" onClick={dismiss}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="primary" disabled={!canSave()} onClick={save}>{t("common.save")}</PaperButton>
                </PaperFlex>
            }
        >
            <form onSubmit={(e) => { e.preventDefault(); save(); }}>
                <NameField value={name()} onInput={setName} disabled={busy()} />
            </form>
        </PaperModal>
    );
}

export function DeleteSiteModal(props: {
    site: PlacedSite | null;
    onDelete: (site: PlacedSite) => Promise<unknown>;
    onClose: () => void;
}) {
    const { busy, submit, dismiss } = createSubmit(() => t("sites.deleteFailed"), () => props.onClose());
    const confirm = () => {
        const site = props.site;
        if (site) void submit(() => props.onDelete(site));
    };
    return (
        <PaperModal
            open={Boolean(props.site)}
            onClose={dismiss}
            title={t("sites.deleteAsk", { name: props.site?.name ?? "" })}
            size="small"
            footer={
                <PaperFlex direction="row" gap="half" justify="end" fullWidth>
                    <PaperButton variant="text" onClick={dismiss}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="danger" disabled={busy()} onClick={confirm}>{t("sites.delete")}</PaperButton>
                </PaperFlex>
            }
        >
            <PaperText preset="body">{t("sites.deleteHint")}</PaperText>
        </PaperModal>
    );
}
