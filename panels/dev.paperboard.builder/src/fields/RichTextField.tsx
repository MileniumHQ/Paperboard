// A text setting that can show the page's values: PaperTokenInput, with a
// value as a token in the Blocks color. Typing `{` lists the values.
import { createMemo } from "solid-js";
import { PaperTokenInput } from "@mileniumhq/paperui";
import type { RichText, ValueDefinition, ValueType } from "../lib/contract";
import { richTextToTokens, tokensToRichText } from "./richText";
import { t } from "../lang";

const typeLabel = (type: ValueType) =>
    ({
        text: t("fields.valueType.text"),
        number: t("fields.valueType.number"),
        list: t("fields.valueType.list"),
    })[type];

export function RichTextField(props: {
    label: string;
    value: RichText;
    onChange: (next: RichText) => void;
    /** the page's values, which `{` offers */
    values: readonly ValueDefinition[];
}) {
    const tokens = createMemo(() => richTextToTokens(props.value));
    const options = createMemo(() => props.values.map((value) => ({ token: value.name, description: typeLabel(value.type), icon: "data_object" })));
    const declared = createMemo(() => new Set(props.values.map((value) => value.name)));
    return (
        <PaperTokenInput
            fullWidth
            label={props.label}
            value={tokens()}
            options={options()}
            color="panel-blocks"
            listLabel={t("fields.richText.pickerLabel")}
            emptyText={t("values.none")}
            onChange={(next) => props.onChange(tokensToRichText(next, declared()))}
        />
    );
}
