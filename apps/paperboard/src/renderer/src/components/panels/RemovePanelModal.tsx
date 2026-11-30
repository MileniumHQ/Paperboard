import { Show, createEffect, createMemo, createSignal, on, type Component } from "solid-js";
import { PaperCheckbox, PaperModal, PaperFlex, PaperButton, PaperText, PaperError, PaperQuote, createAction } from "@mileniumhq/paperui";
import { errorMessage, panelsApi, type PanelItem } from "@mileniumhq/paperapi";
import { logToMain, type ComputerInfo } from "../../lib/shell";
import { reached } from "../launcher/launcherPanels";

export interface RemoveTarget {
    compId: string;
    panel: PanelItem;
}

export interface RemovePanelModalProps {
    /** the panel being removed; null closes the dialog */
    target: RemoveTarget | null;
    /** every computer: the panel goes from all of them */
    computers: ComputerInfo[];
    onClose: () => void;
    /** it is gone from a computer: the shell lets go of it before the dialog closes */
    onRemoved: (compId: string, panelId: string) => Promise<void>;
}

// Confirmation dialog for removing a panel, which goes from every computer.
// Data is kept unless the person ticks the box, and each opening starts with
// it unticked. A removal that left packages behind keeps the dialog open to
// say so.
const RemovePanelModal: Component<RemovePanelModalProps> = (props) => {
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
    const list = new Intl.ListFormat("en", { type: "conjunction" });
    const names = (on: boolean) => list.format(mesh().filter((computer) => reached(computer) === on).map((computer) => computer.name));
    const reachable = () => mesh().some(reached);
    const several = () => mesh().length > 1;

    const close = () => {
        if (!busy()) props.onClose();
    };

    const confirm = async () => {
        const target = props.target;
        if (!target || busy() || !reachable()) return;
        await action.run(`Couldn't remove ${target.panel.name}`, async () => {
            const { id: panelId } = target.panel;
            const on = mesh().filter(reached).map(({ id, name }) => ({ id, name: several() ? name : "" }));
            const options = { deleteData: deleteData() };
            const warnings: string[] = [];
            const failures: string[] = [];
            await Promise.all(on.map(async ({ id, name }) => {
                const said = (text: string) => (name ? `${name}: ${text}` : text);
                try {
                    const { packagesWarning } = await panelsApi.uninstall(panelId, id, options);
                    if (packagesWarning) warnings.push(said(packagesWarning));
                } catch (err) {
                    logToMain("error", "Failed to remove panel:", err);
                    failures.push(said(errorMessage(err)));
                    return;
                }
                await props.onRemoved(id, panelId);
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
            title={leftBehind() ? "Panel Removed" : `Remove ${name()}?`}
            size="small"
            footer={
                <Show when={!leftBehind()} fallback={<PaperButton onClick={close}>Close</PaperButton>}>
                    <PaperButton onClick={close} variant="text" disabled={busy()}>
                        Cancel
                    </PaperButton>
                    <PaperButton onClick={() => void confirm()} variant="danger" disabled={busy() || !reachable()}>
                        {busy() ? "Removing..." : "Remove"}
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
                        {several()
                            ? "It's removed from every computer, and what it runs there stops. Its settings and files stay unless you delete them, so adding it again picks up where you left off."
                            : "What it runs stops. Its settings and files stay unless you delete them, so adding it again picks up where you left off."}
                    </PaperText>
                    <PaperCheckbox
                        checked={deleteData()}
                        disabled={busy() || !reachable()}
                        onChange={setDeleteData}
                        label={several() ? "Delete its data from every computer too" : "Delete its settings and files too"}
                        description={
                            several() && reachable()
                                ? `Its settings, files, saved keys and backups are deleted on ${names(true)}. This can't be undone.`
                                : "Saved keys and backups go with them. This can't be undone."
                        }
                    />
                    <Show when={names(false)}>
                        {(off) => (
                            <PaperQuote variant={deleteData() ? "warning" : "monochrome"} icon="cloud_off">
                                {!reachable() ? `${off()} can't be reached right now, so the panel can't be removed.` : deleteData() ? `${off()} can't be reached right now, so the panel's data there stays. The panel is removed there at the next connection.` : `${off()} can't be reached right now. The panel is removed there at the next connection.`}
                            </PaperQuote>
                        )}
                    </Show>
                </PaperFlex>
            </Show>
        </PaperModal>
    );
};

export default RemovePanelModal;
