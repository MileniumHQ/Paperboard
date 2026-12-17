// The library's Values: the page's declared values, each with what Blocks
// has set it to now, and a way to declare a new one. Each row's menu (its
// button, a right-click or a long press) renames a value everywhere the page
// names it, or deletes it, after asking, once the page no longer shows it. A
// value isn't retyped: the page's settings and Show when depend on its type.
import { createEffect, createSignal, For, on, Show } from "solid-js";
import {
    PaperButton,
    PaperContextMenu,
    PaperContextMenuItem,
    PaperEmptyState,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperList,
    PaperListItem,
    PaperModal,
    PaperSelector,
    PaperSelectorItem,
    showError,
    useContextMenuState,
} from "@mileniumhq/paperui";
import { numberText } from "../canvas/values";
import { useEditor } from "../editor";
import type { ValueData, ValueType } from "../lib/contract";
import { removeValue } from "../lib/document";
import { createDeleteConfirm } from "../shell/DeleteConfirm";
import { t } from "../lang";

const TYPES: readonly ValueType[] = ["text", "number", "list"];
const TYPE_ICONS: Record<ValueType, string> = { text: "text_fields", number: "123", list: "list" };
const TYPE_LABELS: Record<ValueType, () => string> = { text: () => t("values.text"), number: () => t("values.number"), list: () => t("values.list") };
const typeLabel = (type: ValueType) => TYPE_LABELS[type]();

/** What a value holds now, as a line of text. */
function describe(data: ValueData | undefined): string {
    if (!data) return t("values.unset");
    switch (data.type) {
        case "text":
            return data.value;
        case "number":
            return numberText(data.value);
        case "list":
            return t("values.items", { count: data.value.length });
    }
}

export function ValuesList() {
    const editor = useEditor();
    const declared = () => editor.document()?.values ?? [];

    const menu = useContextMenuState();
    const [menuValue, setMenuValue] = createSignal<string | null>(null);
    const closeMenu = () => {
        menu.close();
        setMenuValue(null);
    };
    // each item acts on the row the menu was opened on
    const fromMenu = (act: (name: string) => void) => () => {
        const name = menuValue();
        closeMenu();
        if (name !== null) act(name);
    };

    const rename = createRenameValue();
    const deleteConfirm = createDeleteConfirm({
        ask: (name) => t("values.deleteAsk", { name }),
        hint: () => t("values.deleteHint"),
        action: () => t("values.delete"),
    });
    // what Blocks set it to goes with the save and can't be brought back, so it is asked first
    const remove = async (name: string) => {
        try {
            // refused while the page still shows it: said at once, before asking
            const page = editor.page();
            const doc = editor.document();
            if (!doc) throw new Error("No page is open to change");
            removeValue(doc, name);
            // the value belongs to the page it was asked on
            if (!(await deleteConfirm.confirm(name)) || editor.page() !== page) return;
            editor.apply((now) => removeValue(now, name));
        } catch (err) {
            showError(t("values.deleteFailed"), err);
        }
    };

    return (
        <>
            <Show when={declared().length > 0} fallback={<PaperEmptyState icon="data_object" title={t("values.none")} description={t("values.noneHint")} />}>
                <PaperList name="builder-values" fullWidth borderless background="transparent" selectable={false}>
                    <For each={declared()}>
                        {(value) => (
                            <PaperListItem
                                value={value.name}
                                icon={TYPE_ICONS[value.type]}
                                title={value.name}
                                description={describe(editor.values()[value.name])}
                                onContextMenu={(e: MouseEvent) => {
                                    e.stopPropagation();
                                    setMenuValue(value.name);
                                    menu.openAtMouse(e);
                                }}
                                actions={
                                    <PaperButton
                                        size="tiny"
                                        variant="text"
                                        icon
                                        title={t("values.actions")}
                                        aria-label={t("values.actions")}
                                        onClick={(e: MouseEvent) => {
                                            setMenuValue(value.name);
                                            menu.openBelow(e, { align: "right" });
                                        }}
                                    >
                                        <PaperIcon>more_horiz</PaperIcon>
                                    </PaperButton>
                                }
                            >
                                {value.name}
                            </PaperListItem>
                        )}
                    </For>
                </PaperList>
            </Show>
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={closeMenu}>
                <PaperContextMenuItem icon="edit" onClick={fromMenu(rename.open)}>
                    {t("values.rename")}
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="delete" danger onClick={fromMenu((name) => void remove(name))}>
                    {t("values.delete")}
                </PaperContextMenuItem>
            </PaperContextMenu>
            {rename.modal}
            {deleteConfirm.modal}
        </>
    );
}

/** The Rename value dialog: `open` starts it on a value's name, and `modal` is put in the view. */
function createRenameValue() {
    const editor = useEditor();
    const [from, setFrom] = createSignal<string | null>(null);
    const [name, setName] = createSignal("");
    const trimmed = () => name().trim();
    const taken = () => trimmed() !== from() && (editor.document()?.values.some((value) => value.name === trimmed()) ?? false);
    const canSave = () => trimmed() !== "" && !taken();
    const close = () => setFrom(null);
    // the value belongs to the page it was opened on
    createEffect(on(editor.page, close, { defer: true }));
    const open = (value: string) => {
        setName(value);
        setFrom(value);
    };
    const save = () => {
        const old = from();
        if (old === null || !canSave()) return;
        try {
            // shows at once everywhere the page names it; the store saves it, and puts it back with a toast if the save fails
            editor.renameValue(old, trimmed());
            close();
        } catch (err) {
            // the page changed under the dialog (another window removed the value, or took the name)
            showError(t("values.renameFailed"), err);
        }
    };
    const modal = (
        <PaperModal
            open={from() !== null}
            onClose={close}
            title={t("values.rename")}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={close}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperButton disabled={!canSave()} onClick={save}>
                        {t("common.save")}
                    </PaperButton>
                </>
            }
        >
            <PaperInput
                fullWidth
                label={t("values.name")}
                value={name()}
                error={taken() ? t("values.nameTaken") : undefined}
                onInput={(e) => setName(e.currentTarget.value)}
                onKeyDown={(e) => {
                    if (e.key === "Enter") save();
                }}
                autofocus
            />
        </PaperModal>
    );
    return { open, modal };
}

/** The flyout header's "New value" button, and the dialog it opens. */
export function NewValueButton() {
    const editor = useEditor();
    const [open, setOpen] = createSignal(false);
    const [name, setName] = createSignal("");
    const [type, setType] = createSignal<ValueType>("text");
    const trimmed = () => name().trim();
    const taken = () => editor.document()?.values.some((value) => value.name === trimmed()) ?? false;
    const canCreate = () => trimmed() !== "" && !taken();

    const start = () => {
        setName("");
        setType("text");
        setOpen(true);
    };
    const create = () => {
        if (!canCreate()) return;
        const value = { name: trimmed(), type: type() };
        // shows at once; the store saves it, and puts it back with a toast if the save fails
        editor.apply((doc) => ({ ...doc, values: [...doc.values, value] }));
        setOpen(false);
    };

    return (
        <>
            <PaperButton size="tiny" icon title={t("values.new")} aria-label={t("values.new")} disabled={!editor.document()} onClick={start}>
                <PaperIcon>add</PaperIcon>
            </PaperButton>
            <PaperModal
                open={open()}
                onClose={() => setOpen(false)}
                title={t("values.new")}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setOpen(false)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton disabled={!canCreate()} onClick={create}>
                            {t("values.create")}
                        </PaperButton>
                    </>
                }
            >
                <PaperFlex direction="column" gap="full">
                    <PaperInput
                        fullWidth
                        label={t("values.name")}
                        value={name()}
                        error={taken() ? t("values.nameTaken") : undefined}
                        onInput={(e) => setName(e.currentTarget.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") create();
                        }}
                        autofocus
                    />
                    <PaperSelector name="builder-value-type" horizontal aria-label={t("values.type")} value={type()} onValueChange={(value) => setType(value as ValueType)}>
                        <For each={TYPES}>
                            {(each) => (
                                <PaperSelectorItem value={each} icon={TYPE_ICONS[each]}>
                                    {typeLabel(each)}
                                </PaperSelectorItem>
                            )}
                        </For>
                    </PaperSelector>
                </PaperFlex>
            </PaperModal>
        </>
    );
}
