// Asking before deleting a page with everything on it, or a value, with
// what Blocks set them to, which undo doesn't bring back. One dialog at a time; a newer
// ask answers the one before it with no.
import { createSignal } from "solid-js";
import { PaperButton, PaperModal, PaperText } from "@mileniumhq/paperui";
import { t } from "../lang";

/** What the dialog says: its question about the thing named, what deleting it loses, and its button. */
export interface DeleteWords {
    ask(name: string): string;
    hint(): string;
    action(): string;
}

interface DeleteAsk {
    name: string;
    answer: (go: boolean) => void;
}

/** The Delete dialog: `confirm` asks about the thing named, and `modal` is put in the view. */
export function createDeleteConfirm(words: DeleteWords) {
    const [ask, setAsk] = createSignal<DeleteAsk | null>(null);

    /** resolves true to delete; a newer ask answers the one before it with no */
    const confirm = (name: string) =>
        new Promise<boolean>((resolve) => {
            ask()?.answer(false);
            setAsk({
                name,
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
            title={words.ask(ask()?.name ?? "")}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={() => ask()?.answer(false)}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="danger" onClick={() => ask()?.answer(true)} autofocus>{words.action()}</PaperButton>
                </>
            }
        >
            <PaperText preset="body">{words.hint()}</PaperText>
        </PaperModal>
    );
    return { confirm, modal };
}
