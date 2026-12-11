// Blockly's own questions (a new variable's name, renaming one, deleting one
// still in use), a dropdown's "other…" (askNamed) and a Secret block's new
// secret (askSecret) as PaperUI modals. Blockly asks with the browser's prompt,
// alert and confirm, which a panel's frame isn't allowed to open: without
// this, "Create variable..." would do nothing.
import { createSignal, onCleanup } from "solid-js";
import * as Blockly from "blockly";
import { PaperButton, PaperFlex, PaperInput, PaperModal, PaperText } from "@mileniumhq/paperui";
import { t } from "./lang";

type Ask =
    | { kind: "prompt"; message: string; placeholder: string; value: string; answer(value: string | null): void }
    | { kind: "confirm"; message: string; answer(ok: boolean): void }
    | { kind: "alert"; message: string; answer(): void }
    | { kind: "secret"; placeholder: string; set: boolean; answer(value: SecretAnswer): void };

/** A new secret's text, "clear" to empty the block, or null when nothing changes. */
export type SecretAnswer = { value: string } | "clear" | null;

/** Opens a question of the dialogs on screen; nothing until they are. */
let openPrompt: ((ask: Extract<Ask, { kind: "prompt" | "secret" }>) => void) | null = null;

/** Asks for a value by the name of what it is ("Version"), which the empty field also says. */
export function askNamed(name: string, answer: (value: string | null) => void): void {
    if (!openPrompt) throw new Error(`Asked for a ${name} before the Blocks dialogs were on screen`);
    openPrompt({ kind: "prompt", message: name, placeholder: name, value: "", answer });
}

/** Asks for a secret by what it is ("Token"); one already set can be replaced or cleared, and is never shown. */
export function askSecret(placeholder: string, set: boolean): Promise<SecretAnswer> {
    if (!openPrompt) throw new Error("Asked for a secret before the Blocks dialogs were on screen");
    const open = openPrompt;
    return new Promise((answer) => open({ kind: "secret", placeholder, set, answer }));
}

export function BlocklyDialogs() {
    const [ask, setAsk] = createSignal<Ask | null>(null);
    // what the modal shows while it closes, after the question is answered
    const [shown, setShown] = createSignal<Ask | null>(null);
    const [value, setValue] = createSignal("");
    const prompting = () => {
        const current = shown();
        return current?.kind === "prompt" || current?.kind === "secret" ? current : null;
    };
    /** what a confirm or an alert says */
    const told = () => {
        const current = shown();
        return current?.kind === "confirm" || current?.kind === "alert" ? current.message : null;
    };
    const title = () => {
        const current = shown();
        if (current?.kind === "prompt") return current.message.replace(/:\s*$/, "");
        if (current?.kind === "secret") return current.placeholder;
        return t("dialogs.title");
    };

    const open = (next: Ask) => {
        setShown(next);
        setValue(next.kind === "prompt" ? next.value : "");
        setAsk(next);
    };

    openPrompt = open;
    onCleanup(() => {
        if (openPrompt === open) openPrompt = null;
    });
    // Blockly's own questions ("New variable name:") ask for a name
    Blockly.dialog.setPrompt((message, value, answer) => open({ kind: "prompt", message, placeholder: t("dialogs.namePlaceholder"), value, answer }));
    Blockly.dialog.setConfirm((message, answer) => open({ kind: "confirm", message, answer }));
    Blockly.dialog.setAlert((message, answer) => open({ kind: "alert", message, answer: () => answer?.() }));

    /** Answers the open question: OK, or cancelled. */
    const close = (ok: boolean) => {
        const current = ask();
        if (!current) return;
        setAsk(null);
        // a secret's text goes no further than its answer
        const typed = value();
        setValue("");
        if (current.kind === "prompt") current.answer(ok ? typed : null);
        else if (current.kind === "secret") current.answer(ok ? { value: typed } : null);
        else if (current.kind === "confirm") current.answer(ok);
        else current.answer();
    };

    /** Empties a Secret block. */
    const clear = () => {
        const current = ask();
        if (current?.kind !== "secret") return;
        setAsk(null);
        setValue("");
        current.answer("clear");
    };
    const okLabel = () => {
        const current = shown();
        if (current?.kind !== "secret") return t("dialogs.ok");
        return current.set ? t("dialogs.replace") : t("dialogs.save");
    };

    return (
        <PaperModal
            open={ask() !== null}
            onClose={() => close(false)}
            title={title()}
            footer={
                <>
                    {(() => {
                        const current = shown();
                        return current?.kind === "secret" && current.set ? (
                            <PaperButton variant="text" onClick={clear}>
                                {t("dialogs.clear")}
                            </PaperButton>
                        ) : null;
                    })()}
                    {shown()?.kind === "alert" ? null : (
                        <PaperButton variant="text" onClick={() => close(false)}>
                            {t("common.cancel")}
                        </PaperButton>
                    )}
                    <PaperButton variant="primary" disabled={prompting() !== null && !value().trim()} onClick={() => close(true)}>
                        {okLabel()}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="half">
                {prompting() ? (
                    <PaperInput
                        fullWidth
                        type={prompting()?.kind === "secret" ? "password" : "text"}
                        autocomplete={prompting()?.kind === "secret" ? "off" : undefined}
                        placeholder={prompting()?.placeholder}
                        value={value()}
                        onInput={(e) => setValue(e.currentTarget.value)}
                        onKeyDown={(e) => {
                            if (e.key !== "Enter") return;
                            // Enter answers the question and nothing else: the dialog closes and focus goes back to
                            // the button that asked it, which this same Enter would press again
                            e.preventDefault();
                            if (value().trim()) close(true);
                        }}
                    />
                ) : (
                    <PaperText preset="body">{told()}</PaperText>
                )}
            </PaperFlex>
        </PaperModal>
    );
}
