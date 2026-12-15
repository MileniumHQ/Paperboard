// The one bar over the editor, the same bar Blocks has: the open page's name,
// renamed in place, over the Page, Edit and View menus; in the middle, the
// width the page is laid out at; at the end, Preview and Publish. The width
// and Preview live in src/shell/view.ts, for the canvas to read. A narrow bar
// keeps the menus, which hold the width and Preview too.
import { createSignal, For, Show } from "solid-js";
import {
    PaperButton,
    PaperButtonGroup,
    PaperContextMenuItem,
    PaperContextMenuSub,
    PaperEditorBar,
    PaperEffect,
    PaperFlex,
    PaperIcon,
    PaperMenuBarMenu,
    PaperPopover,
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
    const [publish, setPublish] = createSignal<HTMLButtonElement>();
    const [publishOpen, setPublishOpen] = createSignal(false);

    return (
        <PaperEditorBar
            role="toolbar"
            aria-label={t("regions.topBar")}
            class={styles.bar}
            name={props.page?.name ?? ""}
            nameLabel={t("pages.name")}
            disabled={!open()}
            onRename={(name) => props.page && pages.renameTo(props.page.id, name)}
            menus={
                <>
                    <PaperMenuBarMenu label={t("shell.menu.page")}>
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
                        <PaperContextMenuItem icon="edit" disabled={!open()} onClick={() => props.page && pages.rename(props.page.id)}>
                            {t("pages.rename")}
                        </PaperContextMenuItem>
                        <PaperSeparator role="separator" />
                        <PaperContextMenuItem icon="delete" danger disabled={!open()} onClick={() => props.page && void pages.remove(props.page.id)}>
                            {t("pages.delete")}
                        </PaperContextMenuItem>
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
                </>
            }
            center={
                <PaperButtonGroup size="small" class={styles.devices} aria-label={t("shell.device.label")}>
                    <For each={DEVICES}>
                        {(spec) => (
                            <PaperButton icon title={spec.label()} aria-pressed={device() === spec.value} disabled={!open()} onClick={() => setDevice(spec.value)}>
                                <PaperIcon>{spec.icon}</PaperIcon>
                            </PaperButton>
                        )}
                    </For>
                </PaperButtonGroup>
            }
            end={
                <>
                    <PaperButton size="small" variant="text" class={styles.preview} aria-pressed={previewing()} disabled={!open()} onClick={() => setPreviewing(!previewing())}>
                        <Show when={previewing()} fallback={<><PaperIcon>visibility</PaperIcon>{t("shell.preview")}</>}>
                            <PaperIcon>visibility_off</PaperIcon>
                            {t("shell.exitPreview")}
                        </Show>
                    </PaperButton>
                    {/* not built yet: a press says so, and points at what works today */}
                    <PaperEffect>
                        <PaperButton ref={setPublish} variant="primary" aria-haspopup="dialog" aria-expanded={publishOpen()} onClick={() => setPublishOpen(!publishOpen())}>
                            <PaperIcon>public</PaperIcon>
                            {t("shell.publish")}
                        </PaperButton>
                    </PaperEffect>
                    <PaperPopover open={publishOpen()} anchor={publish()} placement="below" title={t("shell.publishSoon")} onClose={() => setPublishOpen(false)}>
                        <PaperFlex direction="column" align="flex-start" gap="half">
                            <PaperText preset="body">{t("shell.publishSoonHint")}</PaperText>
                            <Show when={open() && !previewing()}>
                                <PaperButton
                                    size="small"
                                    onClick={() => {
                                        setPublishOpen(false);
                                        setPreviewing(true);
                                    }}
                                >
                                    <PaperIcon>visibility</PaperIcon>
                                    {t("shell.preview")}
                                </PaperButton>
                            </Show>
                        </PaperFlex>
                    </PaperPopover>
                </>
            }
        />
    );
}
