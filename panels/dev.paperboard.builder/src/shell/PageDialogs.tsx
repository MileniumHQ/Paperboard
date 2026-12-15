// The pages' two dialogs, from the top bar and the Pages list. Rename stays open until the service has the
// new name, so a refusal is a toast over it and the name typed is still
// there to retry (as Terminal's does). Delete asks first, because a page
// deleted is gone with everything on it.
import { createSignal } from "solid-js";
import { PaperButton, PaperFlex, PaperInput, PaperModal, PaperText, showError } from "@mileniumhq/paperui";
import type { PageSummary } from "../lib/contract";
import { t } from "../lang";

export function createRenamePage(rename: (id: string, name: string) => Promise<void>) {
    const [pageId, setPageId] = createSignal<string | null>(null);
    const [value, setValue] = createSignal("");
    // the page whose new name is being saved
    const [savingPage, setSavingPage] = createSignal<string | null>(null);
    const saving = () => savingPage() !== null && savingPage() === pageId();

    /** opens on the page, starting from its name */
    const open = (page: PageSummary) => {
        setPageId(page.id);
        setValue(page.name);
    };
    const close = () => setPageId(null);
    const canSave = () => value().trim() !== "" && !saving();
    const save = async () => {
        const id = pageId();
        if (!id || !canSave()) return;
        setSavingPage(id);
        try {
            // the new name arrives through the service's pages
            await rename(id, value().trim());
            // another page's may be open by now
            if (pageId() === id) close();
        } catch (err) {
            showError(t("pages.renameFailed"), err);
        } finally {
            setSavingPage((now) => (now === id ? null : now));
        }
    };

    const modal = (
        <PaperModal
            open={pageId() !== null}
            onClose={close}
            title={t("pages.rename")}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={close}>{t("common.cancel")}</PaperButton>
                    <PaperButton disabled={!canSave()} onClick={() => void save()}>
                        {saving() ? t("common.saving") : t("common.save")}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="half">
                <PaperInput
                    fullWidth
                    label={t("pages.name")}
                    value={value()}
                    onInput={(e) => setValue(e.currentTarget.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") void save();
                    }}
                    autofocus
                />
            </PaperFlex>
        </PaperModal>
    );
    return { open, modal };
}

interface DeleteAsk {
    name: string;
    answer: (go: boolean) => void;
}

export function createDeleteConfirm() {
    const [ask, setAsk] = createSignal<DeleteAsk | null>(null);

    /** resolves true to delete; a newer ask answers the one before it with no */
    const confirm = (page: PageSummary) =>
        new Promise<boolean>((resolve) => {
            ask()?.answer(false);
            setAsk({
                name: page.name,
                answer: (go) => {
                    setAsk(null);
                    resolve(go);
                },
            });
        });

    const modal = (
        <PaperModal
            open={ask() !== null}
            onClose={() => ask()?.answer(false)}
            title={t("pages.deleteAsk", { name: ask()?.name ?? "" })}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={() => ask()?.answer(false)}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="danger" onClick={() => ask()?.answer(true)} autofocus>{t("pages.delete")}</PaperButton>
                </>
            }
        >
            <PaperText preset="body">{t("pages.deleteHint")}</PaperText>
        </PaperModal>
    );
    return { confirm, modal };
}
