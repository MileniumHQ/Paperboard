// Closing a tab, or a split's second shell, stops what its shells run: a
// command still running is asked about first, by name.
import { createSignal, For } from "solid-js";
import { PaperButton, PaperCode, PaperFlex, PaperModal, PaperText } from "@mileniumhq/paperui";
import { shortTitle } from "./lib/tabs";
import { t } from "./lang";

interface CloseAsk {
    /** "tab" closes the tab and every shell in it; "split" closes its second shell */
    what: "tab" | "split";
    /** the commands running in the shells it closes, as typed */
    commands: string[];
    answer: (go: boolean) => void;
}

export function createCloseConfirm() {
    const [ask, setAsk] = createSignal<CloseAsk | null>(null);
    const commands = () => ask()?.commands ?? [];
    const closeLabel = () => (ask()?.what === "split" ? t("common.closeSplit") : t("common.closeTab"));

    /** resolves true to close; a newer ask answers the one before it with no */
    const confirm = (what: CloseAsk["what"], running: string[]) =>
        new Promise<boolean>((resolve) => {
            ask()?.answer(false);
            setAsk({
                what,
                commands: running,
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
            title={commands().length === 1 ? t("closeConfirm.stopCommand", { command: shortTitle(commands()[0]) }) : t("closeConfirm.stopCommands", { count: commands().length })}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={() => ask()?.answer(false)}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="danger" onClick={() => ask()?.answer(true)} autofocus>{closeLabel()}</PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="half">
                <PaperText preset="body">
                    {t("closeConfirm.stillRunning", { count: commands().length })}{" "}
                    {ask()?.what === "split" ? t("closeConfirm.closesSplit") : t("closeConfirm.closesTab")}
                </PaperText>
                <For each={commands()}>{(command) => <PaperCode block>{command}</PaperCode>}</For>
            </PaperFlex>
        </PaperModal>
    );
    return { confirm, modal };
}
