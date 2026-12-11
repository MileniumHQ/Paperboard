import { type Component, createEffect, createSignal, For, on, Show } from "solid-js";
import { createLatest, PaperButton, PaperCheckbox, PaperFlex, PaperInput, PaperModal, PaperSelectMenu, PaperSelectMenuItem, PaperText, dismissToast, showError } from "@mileniumhq/paperui";
import { isBrowserShell } from "../../lib/shell";
import { backupProviders, LocationLogo, type BackupProvider } from "./providers";
import DevicePicker from "./DevicePicker";
import { deviceLocationLabel, uniqueLocationLabel } from "./locationLabel";
import { systemErrorWords } from "../../lib/systemErrorWords";
import { errorMessage } from "@mileniumhq/paperapi";
import { t } from "../../../../shared/lang";

// Adding a backup location: pick a provider from the dropdown, then fill in
// that provider's form, or pick a storage device. One computer adds it for all
// of them, once it has checked it can reach it; a storage device is added by
// the computer it's plugged into.
const AddLocationModal: Component<{
    computerId: string;
    /** the names there are, so an unnamed one gets a name of its own */
    takenLabels: readonly string[];
    open: boolean;
    onClose: () => void;
    onAdded: () => void;
}> = (props) => {
    const providers = backupProviders();
    const [kind, setKind] = createSignal<BackupProvider["kind"]>(providers[0].kind);
    const [values, setValues] = createSignal<Record<string, string>>({});
    const [toggles, setToggles] = createSignal<Record<string, boolean>>({});
    const [busy, setBusy] = createSignal(false);
    // the toast of the last refusal, closed once the form is new or goes through
    let refusal: string | null = null;
    const clearRefusal = () => {
        if (refusal) dismissToast(refusal);
        refusal = null;
    };

    const provider = () => providers.find((p) => p.kind === kind()) ?? providers[0];
    const blocked = () => Boolean(provider().needsDesktopApp && isBrowserShell());
    const unpicked = () => Boolean(provider().picksDevice && !values().deviceId);

    const choose = (next: BackupProvider["kind"]) => {
        setKind(next);
        setValues({});
        setToggles({});
        clearRefusal();
    };

    // a fresh form each time the window opens; resetting on close would
    // swap the form while the window animates out
    createEffect(on(() => props.open, (open) => open && choose(providers[0].kind)));

    // a connect that was canceled drops its answer
    const attempt = createLatest();

    // while a connect waits on the person, closing cancels it if its provider can
    const close = () => {
        if (!busy()) return props.onClose();
        const cancel = provider().cancel;
        if (!cancel) return;
        attempt.cancel();
        setBusy(false);
        cancel().then(
            () => props.onClose(),
            (err) => showError(t("addLocation.cancelFailed"), err),
        );
    };

    const submit = async () => {
        const current = attempt();
        setBusy(true);
        clearRefusal();
        try {
            const chosen = provider();
            const named = chosen.defaultLabel ? { label: uniqueLocationLabel(chosen.defaultLabel, props.takenLabels), ...values() } : values();
            await chosen.connect(named, toggles(), props.computerId);
            if (!current()) return;
            setBusy(false);
            close();
            props.onAdded();
        } catch (err) {
            if (current()) refusal = showError(t("addLocation.failed"), systemErrorWords(errorMessage(err)));
        } finally {
            if (current()) setBusy(false);
        }
    };

    return (
        <PaperModal
            open={props.open}
            onClose={close}
            title={t("addLocation.title")}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" disabled={busy() && !provider().cancel} onClick={close}>{t("common.cancel")}</PaperButton>
                    <PaperButton disabled={busy() || blocked() || unpicked()} onClick={() => void submit()}>
                        {busy() ? provider().busyLabel : provider().submitLabel}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="full">
                <PaperSelectMenu name="backup-provider" value={kind()} onValueChange={(value) => choose(String(value) as BackupProvider["kind"])} disabled={busy()} fullWidth>
                    <For each={providers}>
                        {(option) => (
                            <PaperSelectMenuItem value={option.kind} icon={<LocationLogo kind={option.kind} />} description={option.description}>
                                {option.name}
                            </PaperSelectMenuItem>
                        )}
                    </For>
                </PaperSelectMenu>
                <Show when={provider().intro}>
                    {(intro) => <PaperText preset="text">{intro()}</PaperText>}
                </Show>
                <Show when={blocked()}>
                    <PaperText preset="hint" color="warning">{t("addLocation.desktopOnly", { name: provider().name })}</PaperText>
                </Show>
                <Show when={provider().picksDevice}>
                    <DevicePicker
                        selected={values().key ?? null}
                        disabled={busy()}
                        onPick={(device) => {
                            clearRefusal();
                            setValues({ key: device.key, computer: device.computer, deviceId: device.id, label: deviceLocationLabel(device.name, props.takenLabels) });
                        }}
                    />
                </Show>
                <For each={provider().fields}>
                    {(field) => (
                        <PaperInput
                            fullWidth
                            label={field.label}
                            type={field.secret ? "password" : "text"}
                            autocomplete="off"
                            disabled={busy()}
                            value={values()[field.key] ?? ""}
                            onInput={(e) => setValues((prev) => ({ ...prev, [field.key]: e.currentTarget.value }))}
                        />
                    )}
                </For>
                <For each={provider().toggles ?? []}>
                    {(toggle) => (
                        <PaperCheckbox
                            checked={Boolean(toggles()[toggle.key])}
                            onChange={(checked: boolean) => setToggles((prev) => ({ ...prev, [toggle.key]: checked }))}
                            label={toggle.label}
                            description={toggle.description}
                        />
                    )}
                </For>
            </PaperFlex>
        </PaperModal>
    );
};

export default AddLocationModal;
