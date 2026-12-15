// The one bar over the editor. On the left, the open page's name opens its
// own menu, then File, Edit and View; in the middle, the width the page is
// laid out at; on the right, Preview and Publish. The width and Preview live
// in src/shell/view.ts, for the canvas to read. A narrow bar keeps the menus,
// which hold the width and Preview too.
import { For, Show } from "solid-js";
import {
    PaperButton,
    PaperButtonGroup,
    PaperContextMenuItem,
    PaperContextMenuSub,
    PaperEffect,
    PaperFlex,
    PaperIcon,
    PaperMenuBar,
    PaperMenuBarMenu,
    PaperSeparator,
    PaperText,
} from "@mileniumhq/paperui";
import { useEditor } from "../editor";
import { deleteSelected, parentOfSelected, selectParent } from "../editor/selection";
import type { PageSummary } from "../lib/contract";
import { usePageActions } from "./pages";
import { DEVICES, device, previewing, setDevice, setPreviewing } from "./view";
import { t } from "../lang";
import styles from "./TopBar.module.css";

export function TopBar(props: {
    /** the open page, or undefined while none is open */
    page: PageSummary | undefined;
}) {
    const editor = useEditor();
    const pages = usePageActions();
    const open = () => props.page !== undefined;
    // nothing on the page is picked while it is previewed
    const canEdit = () => open() && !previewing() && parentOfSelected(editor) !== undefined;

    return (
        <PaperFlex role="toolbar" aria-label={t("regions.topBar")} direction="row" align="center" gap="full" paddingX="half" paddingY="onefourth" minWidth={0} background="surface" class={styles.bar}>
            <PaperFlex direction="row" align="center" flex minWidth={0}>
                <PaperMenuBar aria-label={t("regions.topBar")} class={styles.menus}>
                    <PaperMenuBarMenu
                        class={styles.name}
                        disabled={!open()}
                        label={
                            <>
                                <PaperText as="span" weight={700} truncate>
                                    {props.page?.name}
                                </PaperText>
                                <PaperIcon>expand_more</PaperIcon>
                            </>
                        }
                    >
                        <PaperContextMenuItem icon="edit" onClick={() => props.page && pages.rename(props.page.id)}>
                            {t("pages.rename")}
                        </PaperContextMenuItem>
                        <PaperSeparator role="separator" />
                        <PaperContextMenuItem icon="delete" danger onClick={() => props.page && void pages.remove(props.page.id)}>
                            {t("pages.delete")}
                        </PaperContextMenuItem>
                    </PaperMenuBarMenu>
                    <PaperMenuBarMenu label={t("shell.menu.file")}>
                        <PaperContextMenuItem icon="add" onClick={pages.create}>
                            {t("pages.new")}
                        </PaperContextMenuItem>
                        <PaperContextMenuSub icon="web" label={t("shell.menu.open")}>
                            <For each={pages.pages()}>
                                {(page) => (
                                    <PaperContextMenuItem checked={page.id === props.page?.id} onClick={() => editor.open(page.id)}>
                                        {page.name}
                                    </PaperContextMenuItem>
                                )}
                            </For>
                        </PaperContextMenuSub>
                    </PaperMenuBarMenu>
                    <PaperMenuBarMenu label={t("shell.menu.edit")}>
                        <PaperContextMenuItem icon="arrow_upward" shortcut={t("shell.escapeKey")} disabled={!canEdit()} onClick={() => selectParent(editor)}>
                            {t("shell.selectParent")}
                        </PaperContextMenuItem>
                        <PaperContextMenuItem icon="delete" shortcut={t("shell.deleteKey")} danger disabled={!canEdit()} onClick={() => deleteSelected(editor)}>
                            {t("inspector.delete")}
                        </PaperContextMenuItem>
                    </PaperMenuBarMenu>
                    <PaperMenuBarMenu label={t("shell.menu.view")}>
                        <PaperContextMenuItem icon="visibility" checked={previewing()} disabled={!open()} onClick={() => setPreviewing(!previewing())}>
                            {t("shell.preview")}
                        </PaperContextMenuItem>
                        <PaperSeparator role="separator" />
                        <For each={DEVICES}>
                            {(spec) => (
                                <PaperContextMenuItem icon={spec.icon} checked={device() === spec.value} onClick={() => setDevice(spec.value)}>
                                    {spec.label()}
                                </PaperContextMenuItem>
                            )}
                        </For>
                    </PaperMenuBarMenu>
                </PaperMenuBar>
            </PaperFlex>
            <PaperButtonGroup size="small" class={styles.devices} aria-label={t("shell.device.label")}>
                <For each={DEVICES}>
                    {(spec) => (
                        <PaperButton icon title={spec.label()} aria-pressed={device() === spec.value} disabled={!open()} onClick={() => setDevice(spec.value)}>
                            <PaperIcon>{spec.icon}</PaperIcon>
                        </PaperButton>
                    )}
                </For>
            </PaperButtonGroup>
            <PaperFlex direction="row" align="center" justify="flex-end" gap="half" flex minWidth={0}>
                <PaperButton size="small" variant="text" class={styles.preview} aria-pressed={previewing()} disabled={!open()} onClick={() => setPreviewing(!previewing())}>
                    <Show when={previewing()} fallback={t("shell.preview")}>
                        {t("shell.exitPreview")}
                    </Show>
                </PaperButton>
                {/* not built yet: it says so on hover instead of pretending */}
                <PaperEffect disabled title={t("shell.publishSoon")}>
                    <PaperButton size="small" variant="primary" disabled>
                        {t("shell.publish")}
                    </PaperButton>
                </PaperEffect>
            </PaperFlex>
        </PaperFlex>
    );
}
