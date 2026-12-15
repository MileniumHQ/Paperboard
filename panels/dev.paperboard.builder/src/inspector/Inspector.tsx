// The settings beside the page: the selected node's, or the page's own
// while nothing is selected. A header says what it is and where, then its
// content, the plain-word settings (Spacing, Align, Background), More
// settings folded away, what a button does when pressed, and Show when.
// Every change applies to the page at once (the editor saves it).
import { createMemo, For, Show, type JSX } from "solid-js";
import { PaperButton, PaperCollapsible, PaperFlex, PaperIcon, PaperInput, PaperText } from "@mileniumhq/paperui";
import { useEditor } from "../editor";
import { deleteSelected } from "../editor/selection";
import { specOf, type PropSpec } from "../lib/components";
import { STACK, type PropValue } from "../lib/contract";
import { labelOf, pathTo, updateNode } from "../lib/document";
import { PropControl } from "./controls";
import { ShowWhenField } from "../fields/ShowWhenField";
import { t } from "../lang";
import styles from "./Inspector.module.css";

/** The plain-word settings, which sit together after a node's content. */
const PLAIN = new Set<PropSpec["control"]>(["spacing", "align", "background"]);

export function Inspector() {
    const editor = useEditor();
    // keyed on the id: another node's settings are another view, the same node's stay as they are
    const shown = () => editor.selected() ?? editor.document()?.root.id;
    return (
        <PaperFlex direction="column" fullHeight scrollable="y" minHeight={0}>
            <Show when={shown()} keyed>
                {(id) => <NodeSettings id={id} />}
            </Show>
        </PaperFlex>
    );
}

/** A group of settings: space sets it apart, not a rule. */
function Section(props: { title?: string; children: JSX.Element }) {
    return (
        <PaperFlex direction="column" gap="full" paddingX="full">
            <Show when={props.title}>
                <PaperText preset="heading">{props.title}</PaperText>
            </Show>
            {props.children}
        </PaperFlex>
    );
}

function NodeSettings(props: { id: string }) {
    const editor = useEditor();
    const path = createMemo(() => {
        const doc = editor.document();
        return doc && pathTo(doc, props.id);
    });
    const node = () => path()?.at(-1);
    const values = () => editor.document()?.values ?? [];

    return (
        <Show when={node()}>
            {(shown) => {
                // a node keeps its type: the spec is read once
                const spec = specOf(shown().type);
                const isPage = () => path()!.length === 1;
                const where = () =>
                    path()!
                        .slice(1, -1)
                        .map(labelOf)
                        .join(" › ") || specOf(path()![0].type).label();
                const main = spec.props.filter((prop) => !prop.more && !PLAIN.has(prop.control));
                const plain = spec.props.filter((prop) => !prop.more && PLAIN.has(prop.control));
                const more = spec.props.filter((prop) => prop.more);

                const set = (key: string) => (value: PropValue) => editor.apply((doc) => updateNode(doc, props.id, { props: { [key]: value } }));
                const control = (prop: PropSpec) => <PropControl nodeId={props.id} spec={prop} value={shown().props[prop.key]} set={set(prop.key)} values={values()} />;

                return (
                    <PaperFlex direction="column" gap="double" class={styles.settings}>
                        <PaperFlex direction="row" align="center" gap="half" padding="full" class={styles.header}>
                            <PaperIcon>{spec.icon}</PaperIcon>
                            <PaperFlex direction="column" flex minWidth={0}>
                                <PaperText preset="label" truncate>
                                    {labelOf(shown())}
                                </PaperText>
                                <Show when={!isPage()}>
                                    <PaperText preset="hint" truncate>
                                        {t("inspector.in", { path: where() })}
                                    </PaperText>
                                </Show>
                            </PaperFlex>
                            <Show when={!isPage()}>
                                <PaperButton size="tiny" icon variant="danger" title={t("inspector.delete")} onClick={() => deleteSelected(editor)}>
                                    <PaperIcon>delete</PaperIcon>
                                </PaperButton>
                            </Show>
                        </PaperFlex>
                        <Show when={main.length > 0}>
                            {/* a row or column has only how it arranges what it holds: no heading over one setting */}
                            <Section title={spec.type === STACK ? undefined : t("inspector.content")}>
                                <For each={main}>{control}</For>
                            </Section>
                        </Show>
                        <Show when={plain.length > 0}>
                            <Section>
                                <For each={plain}>{control}</For>
                            </Section>
                        </Show>
                        <Show when={more.length > 0}>
                            <Section>
                                <PaperCollapsible title={t("inspector.more")}>
                                    <PaperFlex direction="column" gap="full" paddingY="half">
                                        <For each={more}>{control}</For>
                                    </PaperFlex>
                                </PaperCollapsible>
                            </Section>
                        </Show>
                        <Show when={spec.fires}>
                            <Section title={t("inspector.pressed")}>
                                <PaperInput
                                    fullWidth
                                    label={t("blocks.event")}
                                    placeholder={t("blocks.event")}
                                    value={shown().event ?? ""}
                                    onInput={(e) => {
                                        const event = e.currentTarget.value;
                                        editor.apply((doc) => updateNode(doc, props.id, { event: event === "" ? null : event }));
                                    }}
                                />
                            </Section>
                        </Show>
                        <Show when={!isPage()}>
                            <Section title={t("fields.showWhen.groupLabel")}>
                                <ShowWhenField
                                    value={shown().showWhen}
                                    values={values()}
                                    onChange={(showWhen) => editor.apply((doc) => updateNode(doc, props.id, { showWhen }))}
                                />
                            </Section>
                        </Show>
                    </PaperFlex>
                );
            }}
        </Show>
    );
}
