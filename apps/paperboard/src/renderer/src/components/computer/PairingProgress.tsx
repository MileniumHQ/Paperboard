import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { PaperError, PaperLoader, PaperLoaderGroup } from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import { computersApi } from "../../lib/shell";
import type { PairingState } from "../../../../shared/shellContract";
import { t } from "../../../../shared/lang";

const LOOK_MS = 1_000;

/** Each paired computer, as this one gets to know it. One that is off is no failure: it pairs when it's back. */
export default function PairingProgress(props: { first: PairingState[] }) {
    const [computers, setComputers] = createStore<PairingState[]>([]);
    const [failure, setFailure] = createSignal<string | null>(null);
    createEffect(on(() => props.first, (first) => setComputers(reconcile(first.map((c) => ({ ...c })), { key: "id" }))));

    let ended = false;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
        try {
            const now = await computersApi.pairingStates();
            if (ended) return;
            setComputers(reconcile(now, { key: "id" }));
            setFailure(null);
        } catch (err) {
            if (ended) return;
            setFailure(errorMessage(err));
        }
        timer = setTimeout(() => void look(), LOOK_MS);
    };
    timer = setTimeout(() => void look(), LOOK_MS);
    onCleanup(() => {
        ended = true;
        clearTimeout(timer);
    });

    const words = (computer: PairingState) =>
        computer.state === "paired" ? computer.name : computer.state === "pairing" ? t("pairing.pairing", { name: computer.name }) : t("pairing.whenBack", { name: computer.name });

    return (
        <>
            <PaperLoaderGroup aria-live="polite">
                <For each={computers}>
                    {(computer) => (
                        <PaperLoader
                            percent={computer.state === "paired" ? 100 : 0}
                            loaderStatus={computer.state === "paired" ? "success" : computer.state === "pairing" ? "indeterminate" : "waiting"}
                            label={words(computer)}
                        />
                    )}
                </For>
            </PaperLoaderGroup>
            <Show when={failure()}>
                {(why) => <PaperError title={t("pairing.progressFailed")} error={why()} />}
            </Show>
        </>
    );
}
