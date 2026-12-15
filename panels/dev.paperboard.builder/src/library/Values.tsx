// The library's Values: the page's declared values, each with what Blocks
// has set it to now, and a way to declare a new one. A value isn't deleted
// or retyped here: the page's rich text and Show when name values, and the
// service refuses a page that names one it doesn't declare (or as the
// wrong type).
import { createSignal, For, Show } from "solid-js";
import { PaperButton, PaperEmptyState, PaperFlex, PaperIcon, PaperInput, PaperList, PaperListItem, PaperModal, PaperSelector, PaperSelectorItem } from "@mileniumhq/paperui";
import { numberText } from "../canvas/values";
import { useEditor } from "../editor";
import type { ValueData, ValueType } from "../lib/contract";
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
    return (
        <Show when={declared().length > 0} fallback={<PaperEmptyState icon="data_object" title={t("values.none")} description={t("values.noneHint")} />}>
            <PaperList name="builder-values" fullWidth borderless background="transparent" selectable={false}>
                <For each={declared()}>
                    {(value) => (
                        <PaperListItem value={value.name} icon={TYPE_ICONS[value.type]} title={value.name} description={describe(editor.values()[value.name])}>
                            {value.name}
                        </PaperListItem>
                    )}
                </For>
            </PaperList>
        </Show>
    );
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
