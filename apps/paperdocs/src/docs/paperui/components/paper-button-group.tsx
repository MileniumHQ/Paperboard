import { createSignal, For } from "solid-js";
import {
    PaperButton,
    PaperButtonGroup,
    PaperCard,
    PaperCode,
    PaperFlex,
    PaperIcon,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

const DEVICES = [
    { value: "desktop", icon: "desktop_windows", label: "Desktop" },
    { value: "tablet", icon: "tablet", label: "Tablet" },
    { value: "phone", icon: "smartphone", label: "Phone" },
];

const SPACINGS = ["Tight", "Normal", "Roomy"];

export default function PaperButtonGroupDoc() {
    const [device, setDevice] = createSignal("desktop");
    const [spacing, setSpacing] = createSignal("Normal");

    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperButtonGroup</PaperText>
            <PaperText preset="body" as="p">
                PaperButtonGroup joins a few <PaperLink href="/docs/paperui/paperbutton/">PaperButtons</PaperLink> on one track, like a toggle with more than two places.
                Use it for two to five short choices where one holds, such as the width a page is shown at or a list's view.
                Use <PaperLink href="/docs/paperui/paperselectmenu/">PaperSelectMenu</PaperLink> for a longer list, and <PaperLink href="/docs/paperui/paperselector/">PaperSelector</PaperLink> when each choice needs a line of explanation.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                Put PaperButtons inside the group and set <PaperCode>aria-pressed</PaperCode> on each: a knob slides to the one that holds.
                Name the group with <PaperCode>aria-label</PaperCode>, and give an icon button a <PaperCode>title</PaperCode>.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex direction="row" align="center" gap="double" wrap>
                    <PaperButtonGroup size="small" aria-label="Width">
                        <For each={DEVICES}>
                            {(item) => (
                                <PaperButton icon title={item.label} aria-pressed={device() === item.value} onClick={() => setDevice(item.value)}>
                                    <PaperIcon>{item.icon}</PaperIcon>
                                </PaperButton>
                            )}
                        </For>
                    </PaperButtonGroup>
                    <PaperButtonGroup size="small" aria-label="Spacing">
                        <For each={SPACINGS}>
                            {(item) => (
                                <PaperButton aria-pressed={spacing() === item} onClick={() => setSpacing(item)}>
                                    {item}
                                </PaperButton>
                            )}
                        </For>
                    </PaperButtonGroup>
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`import { createSignal, For } from "solid-js";
import { PaperButton, PaperButtonGroup, PaperIcon } from "@mileniumhq/paperui";

const DEVICES = [
    { value: "desktop", icon: "desktop_windows", label: "Desktop" },
    { value: "tablet", icon: "tablet", label: "Tablet" },
    { value: "phone", icon: "smartphone", label: "Phone" },
];

export function Example() {
    const [device, setDevice] = createSignal("desktop");

    return (
        <PaperButtonGroup size="small" aria-label="Width">
            <For each={DEVICES}>
                {(item) => (
                    <PaperButton
                        icon
                        title={item.label}
                        aria-pressed={device() === item.value}
                        onClick={() => setDevice(item.value)}
                    >
                        <PaperIcon>{item.icon}</PaperIcon>
                    </PaperButton>
                )}
            </For>
        </PaperButtonGroup>
    );
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="full-width">Full width</PaperText>
            <PaperText preset="body" as="p">
                With <PaperCode>fullWidth</PaperCode> the group stretches across its container and its buttons share the width evenly, for a choice in a settings column.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperButtonGroup size="small" fullWidth aria-label="Spacing">
                    <For each={SPACINGS}>
                        {(item) => (
                            <PaperButton aria-pressed={spacing() === item} onClick={() => setSpacing(item)}>
                                {item}
                            </PaperButton>
                        )}
                    </For>
                </PaperButtonGroup>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperButtonGroup size="small" fullWidth aria-label="Spacing">
    <For each={["Tight", "Normal", "Roomy"]}>
        {(item) => (
            <PaperButton aria-pressed={spacing() === item} onClick={() => setSpacing(item)}>
                {item}
            </PaperButton>
        )}
    </For>
</PaperButtonGroup>`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="props">Props</PaperText>
            <PaperText preset="body" as="p">
                PaperButtonGroupProps extends <PaperCode>JSX.HTMLAttributes&lt;HTMLDivElement&gt;</PaperCode>.
                The element has <PaperCode>role="group"</PaperCode> unless you pass another <PaperCode>role</PaperCode>.
            </PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Prop</th>
                        <th>Type</th>
                        <th>Default</th>
                        <th>Effect</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td><PaperCode>size</PaperCode></td>
                        <td><PaperCode>PaperButtonSize</PaperCode></td>
                        <td><PaperCode>"medium"</PaperCode></td>
                        <td>The size of every button in the group. The group is that size's height, the height of a PaperButton or PaperInput of the same size, so it lines up with the controls beside it.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>fullWidth</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Stretches the group across its container. Its buttons share the width evenly.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>class</PaperCode>, <PaperCode>classList</PaperCode></td>
                        <td>Solid props</td>
                        <td>No default</td>
                        <td>Added to the group.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>Each button takes the group's size, whatever its own <PaperCode>size</PaperCode> says, and the group's look, whatever its <PaperCode>variant</PaperCode> says: bare on the track, with the knob under the one that has <PaperCode>aria-pressed="true"</PaperCode>. Only one can have it.</li>
                <li>The group holds no value of its own. Your signal decides which button is pressed, so a choice that fails to save can fall back.</li>
                <li>Every button is its own tab stop, and a disabled one is dimmed as usual.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
