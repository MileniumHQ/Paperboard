import { Show, createEffect, createMemo, createSignal, on, type Component } from "solid-js";
import {
    PaperCheckbox,
    PaperModal,
    PaperFlex,
    PaperButton,
    PaperText,
    PaperError,
    PaperQuote,
    createAction,
} from "@mileniumhq/paperui";
import { errorMessage, panelsApi, type PanelItem } from "@mileniumhq/paperapi";
import { logToMain, type ComputerInfo } from "../../lib/shell";

export interface UninstallTarget {
    compId: string;
    panel: PanelItem;
}

export interface UninstallPanelModalProps {
    /** the panel being uninstalled; null closes the dialog */
    target: UninstallTarget | null;
    /** every computer: the panel's data is deleted on all of them */
    computers: ComputerInfo[];
    onClose: () => void;
    /** the panel is gone: the shell lets go of it before the dialog closes */
    onUninstalled: (target: UninstallTarget) => Promise<void>;
}

// Confirmation dialog for uninstalling a panel. Data is kept unless the
// person ticks the box, and each opening starts with it unticked. Ticked, the
// panel and its data go from every computer. An uninstall that left packages
// behind keeps the dialog open to say so.
const UninstallPanelModal: Component<UninstallPanelModalProps> = (props) => {
    const action = createAction();
    const busy = action.busy;
    const [deleteData, setDeleteData] = createSignal(false);
    // the panel is gone, but the packages only it used are still on the computer: why
    const [leftBehind, setLeftBehind] = createSignal("");
    // the name the title asks about, kept while the dialog fades out
    const [name, setName] = createSignal("");

    createEffect(
        on(
            () => props.target,
            (target) => {
                setDeleteData(false);
                setLeftBehind("");
                if (target) setName(target.panel.name);
            },
        ),
    );

    // the computers paired with each other; one paired one way is only itself
    const mesh = createMemo(() => {
        const id = props.target?.compId;
        const own = props.computers.find((computer) => computer.id === id);
        return own?.sharedId ? props.computers.filter((computer) => computer.sharedId) : own ? [own] : [];
    });
    const names = (connected: boolean) =>
        new Intl.ListFormat("en", { type: "conjunction" }).format(mesh().filter((computer) => computer.status.connected === connected).map((computer) => computer.name));
    const everywhere = () => deleteData() && mesh().length > 1;

    const close = () => {
        if (!busy()) props.onClose();
    };

    const confirm = async () => {
        const target = props.target;
        if (!target || busy()) return;
        await action.run(`Couldn't uninstall ${target.panel.name}`, async () => {
            const panel = { ...target.panel };
            const on = everywhere() ? mesh().filter((computer) => computer.status.connected).map(({ id, name }) => ({ id, name })) : [{ id: target.compId, name: "" }];
            const options = { deleteData: deleteData() };
            const warnings: string[] = [];
            const failures: string[] = [];
            await Promise.all(on.map(async ({ id, name }) => {
                const said = (text: string) => (name ? `${name}: ${text}` : text);
                try {
                    const { packagesWarning } = await panelsApi.uninstall(panel.id, id, options);
                    if (packagesWarning) warnings.push(said(packagesWarning));
                } catch (err) {
                    logToMain("error", "Failed to uninstall panel:", err);
                    failures.push(said(errorMessage(err)));
                    return;
                }
                await props.onUninstalled({ compId: id, panel });
            }));
            if (failures.length > 0) throw new Error(failures.join("\n"));
            if (warnings.length > 0) setLeftBehind(warnings.join("\n"));
            else props.onClose();
        });
    };

    return (
        <PaperModal
            open={props.target !== null}
            onClose={close}
            title={leftBehind() ? "Panel Uninstalled" : `Uninstall ${name()}?`}
            size="small"
            footer={
                <Show when={!leftBehind()} fallback={<PaperButton onClick={close}>Close</PaperButton>}>
                    <PaperButton onClick={close} variant="text" disabled={busy()}>
                        Cancel
                    </PaperButton>
                    <PaperButton onClick={() => void confirm()} variant="danger" disabled={busy()}>
                        {busy() ? "Uninstalling..." : "Uninstall"}
                    </PaperButton>
                </Show>
            }
        >
            <Show when={leftBehind()}>
                {(why) => <PaperError alert title={`Couldn't remove the packages only ${props.target?.panel.name ?? "the panel"} used`} error={why()} />}
            </Show>
            <Show when={!leftBehind() && props.target}>
                <PaperFlex direction="column" gap="full">
                    <PaperText preset="text">
                        Its settings and files stay unless you delete them, so installing it again picks up where you left off.
                    </PaperText>
                    <PaperCheckbox
                        checked={deleteData()}
                        disabled={busy()}
                        onChange={setDeleteData}
                        label={mesh().length > 1 ? "Delete it and its data from every computer" : "Delete its settings and files too"}
                        description={
                            mesh().length > 1
                                ? `Its settings, files, saved keys and backups are deleted on ${names(true)}. This can't be undone.`
                                : "Saved keys and backups go with them. This can't be undone."
                        }
                    />
                    <Show when={everywhere() && names(false)}>
                        {(off) => <PaperQuote variant="warning">{off()} can't be reached right now, so what's there stays.</PaperQuote>}
                    </Show>
                </PaperFlex>
            </Show>
        </PaperModal>
    );
};

export default UninstallPanelModal;
