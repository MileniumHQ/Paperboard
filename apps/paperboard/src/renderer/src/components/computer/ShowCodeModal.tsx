import { createEffect, createSignal, on, onCleanup, Show, type Component } from "solid-js";
import { createLatest, PaperButton, PaperError, PaperFlex, PaperLink, PaperModal, PaperText, showError, showToast } from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import { computersApi } from "../../lib/shell";
import type { PairingCode } from "../../../../shared/shellContract";

const LOOK_MS = 1_000;

/** The code another computer enters to add this one. It ends with the dialog, or once it's entered. */
const ShowCodeModal: Component<{ open: boolean; onClose: () => void }> = (props) => {
    const [shown, setShown] = createSignal<PairingCode | null>(null);
    const [failure, setFailure] = createSignal<string | null>(null);
    const latest = createLatest();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const hide = () => {
        computersApi.hideCode().catch((err) => showError("The pairing code is still open on this computer", err));
    };

    const look = async (current: () => boolean) => {
        try {
            const status = await computersApi.codeStatus();
            if (!current()) return;
            if (!status.waiting) {
                if (status.paired) showToast({ variant: "success", title: "Computer added", message: `${status.paired} and this computer can reach each other.` });
                else showToast({ title: "The pairing code ended", message: "Show a new one to add a computer." });
                props.onClose();
                return;
            }
        } catch (err) {
            if (!current()) return;
            setFailure(errorMessage(err));
            return;
        }
        timer = setTimeout(() => void look(current), LOOK_MS);
    };

    const show = async () => {
        const current = latest();
        clearTimeout(timer);
        setFailure(null);
        try {
            const code = await computersApi.showCode();
            // closed before the code came
            if (!current()) return hide();
            setShown(code);
            void look(current);
        } catch (err) {
            if (current()) setFailure(errorMessage(err));
        }
    };

    const end = () => {
        latest.cancel();
        clearTimeout(timer);
        if (!shown()) return;
        hide();
    };

    createEffect(on(() => props.open, (open) => {
        if (!open) return end();
        setShown(null);
        void show();
    }, { defer: true }));
    onCleanup(() => { if (props.open) end(); });

    return (
        <PaperModal
            open={props.open}
            onClose={() => props.onClose()}
            title="Add this computer"
            size="small"
            footer={<PaperButton onClick={() => props.onClose()}>Cancel</PaperButton>}
        >
            <Show when={failure()}>
                {(why) => <PaperError title="Couldn't show a code" error={why()} action={{ label: "Try again", onClick: () => void show() }} />}
            </Show>
            <Show when={shown()}>
                {(code) => (
                    <PaperFlex direction="column" align="center" gap="full" padding="full">
                        <PaperText preset="title" aria-label={`Code ${code().code}`}>{`${code().code.slice(0, 3)} ${code().code.slice(3)}`}</PaperText>
                        <PaperText preset="hint" style={{ "text-align": "center" }}>
                            On the other computer, open Settings, choose Add Computer, pick {code().name} ({code().address}), and enter this code. It ends in 10 minutes. <PaperLink href="https://paperboard.dev/docs/paperboard/pairing/" target="_blank">How pairing works</PaperLink>
                        </PaperText>
                    </PaperFlex>
                )}
            </Show>
        </PaperModal>
    );
};

export default ShowCodeModal;
