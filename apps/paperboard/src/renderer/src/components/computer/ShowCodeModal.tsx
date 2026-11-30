import { createEffect, createSignal, on, onCleanup, Show, type Component } from "solid-js";
import { createLatest, PaperButton, PaperError, PaperFlex, PaperLink, PaperLoader, PaperModal, PaperText, showError, showToast } from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import { computersApi } from "../../lib/shell";
import PairingProgress from "./PairingProgress";
import type { PairingCode, PairingState } from "../../../../shared/shellContract";

const LOOK_MS = 1_000;

/** The code another computer enters to add this one. It ends with the dialog, or once it's entered. */
const ShowCodeModal: Component<{ open: boolean; onClose: () => void }> = (props) => {
    const [shown, setShown] = createSignal<PairingCode | null>(null);
    // who entered the code, when there are more computers to pair with
    const [pairing, setPairing] = createSignal<PairingState[] | null>(null);
    const [failure, setFailure] = createSignal<{ title: string; why: string; retry: () => void } | null>(null);
    const latest = createLatest();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const hide = () => {
        computersApi.hideCode().catch((err) => showError("The pairing code is still open on this computer", err));
    };

    const look = async (current: () => boolean) => {
        setFailure(null);
        try {
            const status = await computersApi.codeStatus();
            if (!current()) return;
            if (!status.waiting) {
                if (status.paired) {
                    // it's added, whether or not the others can be seen
                    const computers = await computersApi.pairingStates().catch((err) => {
                        showError("Couldn't see how the other computers are pairing", err);
                        return [];
                    });
                    if (!current()) return;
                    setShown(null);
                    if (computers.length > 1) return void setPairing(computers);
                    showToast({ variant: "success", title: "Computer added", message: `${status.paired} and this computer can reach each other.` });
                } else showToast({ title: "The pairing code ended", message: "Show a new one to add a computer." });
                props.onClose();
                return;
            }
        } catch (err) {
            if (!current()) return;
            setFailure({ title: "Couldn't check whether the code was entered", why: errorMessage(err), retry: () => void look(current) });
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
            if (current()) setFailure({ title: "Couldn't show a code", why: errorMessage(err), retry: () => void show() });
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
        setPairing(null);
        void show();
    }, { defer: true }));
    onCleanup(() => { if (props.open) end(); });

    return (
        <PaperModal
            open={props.open}
            onClose={() => props.onClose()}
            title={pairing() ? "Pairing Your Computers" : "Add This Computer"}
            size="small"
            footer={<PaperButton variant={pairing() ? "primary" : undefined} onClick={() => props.onClose()}>{pairing() ? "Done" : "Cancel"}</PaperButton>}
        >
            <Show when={failure()}>
                {(failed) => <PaperError title={failed().title} error={failed().why} action={{ label: "Try again", onClick: failed().retry }} />}
            </Show>
            {/* not as the dialog leaves */}
            <Show when={props.open && !shown() && !pairing() && !failure()}>
                <PaperFlex direction="column" padding="full">
                    <PaperLoader percent={0} loaderStatus="indeterminate" label="Getting a code..." />
                </PaperFlex>
            </Show>
            <Show when={pairing()}>
                {(computers) => (
                    <PaperFlex direction="column" gap="full" padding="full">
                        <PairingProgress first={computers()} />
                    </PaperFlex>
                )}
            </Show>
            <Show when={shown()}>
                {(code) => (
                    <PaperFlex direction="column" align="center" gap="full" padding="full">
                        <PaperText preset="title" aria-label={`Code ${code().code.split("").join(" ")}`}>{`${code().code.slice(0, 3)} ${code().code.slice(3)}`}</PaperText>
                        <PaperText preset="hint" style={{ "text-align": "center" }}>
                            On the other computer, open Settings › Computers, choose Add Computer, pick {code().name} ({code().address}), and enter this code. It ends in 10 minutes. <PaperLink href="https://paperboard.dev/docs/paperboard/pairing/" target="_blank">How pairing works</PaperLink>
                        </PaperText>
                    </PaperFlex>
                )}
            </Show>
        </PaperModal>
    );
};

export default ShowCodeModal;
