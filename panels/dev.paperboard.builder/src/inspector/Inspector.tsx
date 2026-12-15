// The settings beside the page: the selected node's, or the page's own
// while nothing is selected. A header says what it is and where, then its
// content, the plain-word settings (Spacing, Align, Background), More
// settings folded away, what a button does when pressed, and Show when.
// Every change applies to the page at once (the editor saves it).
import { createMemo, For, Show, type JSX } from "solid-js";
import { PaperButton, PaperCollapsible, PaperFlex, PaperIcon, PaperInput, PaperSeparator, PaperText } from "@mileniumhq/paperui";
import { useEditor } from "../editor";
import { specOf, type PropSpec } from "../lib/components";
import { STACK, type PropValue } from "../lib/contract";
import { pathTo, removeNode, updateNode } from "../lib/document";
import { PropControl } from "./controls";
import { ShowWhenField } from "../fields/ShowWhenField";
import { t } from "../lang";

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

function Section(props: { title?: string; children: JSX.Element }) {
    return (
        <>
            <PaperSeparator flush />
            <PaperFlex direction="column" gap="full" padding="full">
                <Show when={props.title}>
                    <PaperText preset="section">{props.title}</PaperText>
                </Show>
                {props.children}
            </PaperFlex>
        </>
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
                        .map((above) => specOf(above.type).label())
                        .join(" › ") || specOf(path()![0].type).label();
                const main = spec.props.filter((prop) => !prop.more && !PLAIN.has(prop.control));
                const plain = spec.props.filter((prop) => !prop.more && PLAIN.has(prop.control));
                const more = spec.props.filter((prop) => prop.more);

                const set = (key: string) => (value: PropValue) => editor.apply((doc) => updateNode(doc, props.id, { props: { [key]: value } }));
                const control = (prop: PropSpec) => <PropControl nodeId={props.id} spec={prop} value={shown().props[prop.key]} set={set(prop.key)} values={values()} />;

                return (
                    <>
                        <PaperFlex direction="row" align="center" gap="half" padding="full">
                            <PaperIcon>{spec.icon}</PaperIcon>
                            <PaperFlex direction="column" flex minWidth={0}>
                                <PaperText preset="heading" truncate>
                                    {spec.label()}
                                </PaperText>
                                <Show when={!isPage()}>
                                    <PaperText preset="hint" truncate>
                                        {t("inspector.in", { path: where() })}
                                    </PaperText>
                                </Show>
                            </PaperFlex>
                            <Show when={!isPage()}>
                                <PaperButton size="tiny" icon variant="danger" title={t("inspector.delete")} onClick={() => editor.apply((doc) => removeNode(doc, props.id))}>
                                    <PaperIcon>delete</PaperIcon>
                                </PaperButton>
                            </Show>
                        </PaperFlex>
                        <Show when={main.length > 0}>
                            {/* a group has only how it arranges what it holds: no heading over one setting */}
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
                                    label={t("inspector.event")}
                                    placeholder={t("inspector.event")}
                                    value={shown().event ?? ""}
                                    onInput={(e) => {
                                        const event = e.currentTarget.value;
                                        editor.apply((doc) => updateNode(doc, props.id, { event: event === "" ? null : event }));
                                    }}
                                />
                                <PaperText preset="hint">{t("inspector.eventHint")}</PaperText>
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
                    </>
                );
            }}
        </Show>
    );
}
