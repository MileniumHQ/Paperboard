import { Show, createEffect, createMemo, createSignal, on, type Component } from "solid-js";
import { PaperCheckbox, PaperModal, PaperFlex, PaperButton, PaperText, PaperError, PaperQuote, createAction } from "@mileniumhq/paperui";
import { panelsApi, type PanelItem } from "@mileniumhq/paperapi";
import { logToMain, type ComputerInfo } from "../../lib/shell";
import { reached } from "../launcher/launcherPanels";
import { removePanel, removesFrom } from "./removePanel";
import { t } from "../../../../shared/lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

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

    const mesh = createMemo(() => removesFrom(props.target?.compId, props.computers));
    const list = new Intl.ListFormat(currentLanguage(), { type: "conjunction" });
    const names = (on: boolean) => list.format(mesh().filter((computer) => reached(computer) === on).map((computer) => computer.name));
    const reachable = () => mesh().some(reached);
    const several = () => mesh().length > 1;

    const close = () => {
        if (!busy()) props.onClose();
    };

    const confirm = async () => {
        const target = props.target;
        if (!target || busy() || !reachable()) return;
        await action.run(t("panels.removeFailed", { name: target.panel.name }), async () => {
            const { id: panelId } = target.panel;
            const options = { deleteData: deleteData() };
            const { warnings, failures } = await removePanel(mesh().filter(reached).map(({ id, name }) => ({ id, name })), several(), {
                uninstall: (id) => panelsApi.uninstall(panelId, id, options),
                removed: (id) => props.onRemoved(id, panelId),
                failed: (err) => logToMain("error", "Failed to remove panel:", err),
            });
            if (failures.length > 0) throw new Error(failures.join("\n"));
            if (warnings.length > 0) setLeftBehind(warnings.join("\n"));
            else props.onClose();
        });
    };

    return (
        <PaperModal
            open={props.target !== null}
            onClose={close}
            title={leftBehind() ? t("panels.removed") : t("panels.removeTitle", { name: name() })}
            size="small"
            footer={
                <Show when={!leftBehind()} fallback={<PaperButton onClick={close}>{t("common.close")}</PaperButton>}>
                    <PaperButton onClick={close} variant="text" disabled={busy()}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperButton onClick={() => void confirm()} variant="danger" disabled={busy() || !reachable()}>
                        {busy() ? t("panels.removing") : t("panels.removeButton")}
                    </PaperButton>
                </Show>
            }
        >
            <Show when={leftBehind()}>
                {(why) => <PaperError alert title={t("panels.packagesLeft", { name: props.target?.panel.name ?? t("panels.thePanel") })} error={why()} />}
            </Show>
            <Show when={!leftBehind() && props.target}>
                <PaperFlex direction="column" gap="full">
                    <PaperText preset="text">
                        {several()
                            ? t("panels.removeEverywhere")
                            : t("panels.removeHere")}
                    </PaperText>
                    <PaperCheckbox
                        checked={deleteData()}
                        disabled={busy() || !reachable()}
                        onChange={setDeleteData}
                        label={several() ? t("panels.deleteDataEverywhere") : t("panels.deleteData")}
                        description={
                            several() && reachable()
                                ? t("panels.deleteDataOn", { computers: names(true) })
                                : t("panels.deleteDataHint")
                        }
                    />
                    <Show when={names(false)}>
                        {(off) => (
                            <PaperQuote variant={deleteData() ? "warning" : "monochrome"} icon="cloud_off">
                                {!reachable() ? t("panels.offCantRemove", { computers: off() }) : deleteData() ? t("panels.offDataStays", { computers: off() }) : t("panels.offLater", { computers: off() })}
                            </PaperQuote>
                        )}
                    </Show>
                </PaperFlex>
            </Show>
        </PaperModal>
    );
};

export default RemovePanelModal;
