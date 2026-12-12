// Renaming a tab. The modal stays open until the service has the new name,
// so a refusal is a toast over it, and the name typed is still there to retry.
import { createSignal } from "solid-js";
import { PaperButton, PaperFlex, PaperInput, PaperModal, showError } from "@mileniumhq/paperui";
import { terminalOn } from "./client";
import { placeOf } from "./lib/placed";
import { t } from "./lang";

export function createRenameTab() {
    const [tabId, setTabId] = createSignal<string | null>(null);
    const [value, setValue] = createSignal("");
    // the tab whose new name is being saved
    const [savingTab, setSavingTab] = createSignal<string | null>(null);
    const saving = () => savingTab() !== null && savingTab() === tabId();

    /** opens on the tab, starting from the name it shows */
    const open = (id: string, shown: string) => {
        setTabId(id);
        setValue(shown);
    };
    const close = () => setTabId(null);
    const canSave = () => value().trim() !== "" && !saving();
    const save = async () => {
        const id = tabId();
        if (!id || !canSave()) return;
        setSavingTab(id);
        try {
            // the new label arrives through the service's state
            const { computer, session } = placeOf(id);
            await terminalOn(computer).calls.renameTab({ id: session, label: value().trim() });
            // another tab's may be open by now
            if (tabId() === id) close();
        } catch (err) {
            showError(t("errors.renameTab"), err);
        } finally {
            setSavingTab((now) => (now === id ? null : now));
        }
    };

    const modal = (
        <PaperModal
            open={tabId() !== null}
            onClose={close}
            title={t("common.renameTab")}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={close}>{t("common.cancel")}</PaperButton>
                    <PaperButton disabled={!canSave()} onClick={() => void save()}>
                        {saving() ? t("rename.saving") : t("common.save")}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="half">
                <PaperInput
                    fullWidth
                    label={t("rename.tabName")}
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
