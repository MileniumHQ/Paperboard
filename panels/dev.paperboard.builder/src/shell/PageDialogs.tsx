// The Rename page dialog, from the top bar and the Pages list. The new name
// shows at once and saves with the site; a refusal (a blank name) is a
// toast over the dialog, with the name typed still there.
import { createSignal } from "solid-js";
import { PaperButton, PaperFlex, PaperInput, PaperModal } from "@mileniumhq/paperui";
import type { SitePage } from "../lib/contract";
import { t } from "../lang";

export function createRenamePage(rename: (id: string, name: string) => void) {
    const [pageId, setPageId] = createSignal<string | null>(null);
    const [value, setValue] = createSignal("");

    /** opens on the page, starting from its name */
    const open = (page: SitePage) => {
        setPageId(page.id);
        setValue(page.name);
    };
    const close = () => setPageId(null);
    const canSave = () => value().trim() !== "";
    const save = () => {
        const id = pageId();
        if (!id || !canSave()) return;
        rename(id, value().trim());
        close();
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
                    <PaperButton disabled={!canSave()} onClick={save}>{t("common.save")}</PaperButton>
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
                        if (e.key === "Enter") save();
                    }}
                    autofocus
                />
            </PaperFlex>
        </PaperModal>
    );
    return { open, modal };
}
