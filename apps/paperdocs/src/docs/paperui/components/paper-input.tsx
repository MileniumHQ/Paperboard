import { createSignal } from "solid-js";
import {
    PaperButton,
    PaperCard,
    PaperCode,
    PaperFlex,
    PaperInput,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PaperInputDoc() {
    const [name, setName] = createSignal("");
    const [code, setCode] = createSignal("");
    const [accent, setAccent] = createSignal("#8a3febaa");
    const [symbol, setSymbol] = createSignal("dns");

    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperInput</PaperText>
            <PaperText preset="body" as="p">
                PaperInput is a text field with an optional label in its border, a leading icon, and validation styling.
                Use it for every single-line field in a panel, and set <PaperCode>multiline</PaperCode> for a text area.
                Every native input attribute passes through.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                Set <PaperCode>label</PaperCode> to name the field.
                The label sits in a notch of the top border and is the input's accessible name.
                Read the value from <PaperCode>onInput</PaperCode> with <PaperCode>e.currentTarget.value</PaperCode>.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperInput
                    label="Name"
                    placeholder="Text"
                    value={name()}
                    onInput={(e) => setName(e.currentTarget.value)}
                />
            </PaperCard>
            <PaperCode block language="tsx">
{`import { createSignal } from "solid-js";
import { PaperCard, PaperInput } from "@mileniumhq/paperui";

export function Example() {
    const [name, setName] = createSignal("");

    return (
        <PaperCard padding="double" surface="front">
            <PaperInput
                label="Name"
                placeholder="Text"
                value={name()}
                onInput={(e) => setName(e.currentTarget.value)}
            />
        </PaperCard>
    );
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="color">Color</PaperText>
            <PaperText preset="body" as="p">
                Set <PaperCode>type="color"</PaperCode> to show a swatch and its hex value.
                Click the field or press Enter to open the picker. Move across the spectrum for saturation and up for brightness.
                Each handle takes the arrow keys. You can also enter hex with or without the leading #. Escape closes the picker and returns focus to the field.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex direction="row" gap="full" wrap>
                    <PaperInput type="color" label="Accent" alpha value={accent()} onChange={(e) => setAccent(e.currentTarget.value)} />
                    <PaperInput type="color" label="Outline" defaultValue="#059a46" presets={["#059a46", "#e7a203", "#e6293f"]} />
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`const [accent, setAccent] = createSignal("#8a3febaa");

<PaperInput type="color" label="Accent" alpha
    value={accent()} onChange={(e) => setAccent(e.currentTarget.value)} />

<PaperInput type="color" label="Outline" defaultValue="#059a46"
    presets={["#059a46", "#e7a203", "#e6293f"]} />`}
            </PaperCode>
            <PaperText preset="body" as="p">
                Dragging previews the color in the field. On release, a changed color fires <PaperCode>onInput</PaperCode> and then <PaperCode>onChange</PaperCode> once.
                Read <PaperCode>e.currentTarget.value</PaperCode> as <PaperCode>#rrggbb</PaperCode>, or <PaperCode>#rrggbbaa</PaperCode> with <PaperCode>alpha</PaperCode>.
                Six digits with <PaperCode>alpha</PaperCode> give a fully opaque color.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="symbol">Symbol</PaperText>
            <PaperText preset="body" as="p">
                Set <PaperCode>type="symbol"</PaperCode> to pick an icon, an emoji, or a monogram, kept as one <PaperLink href="/docs/paperui/papericon/#symbols">PaperSymbol</PaperLink> string.
                The field shows the symbol and its name. Click it or press Enter to open the picker on the tab that matches its value.
                Icon and Emoji search by name and keywords as you type. The arrow keys move through the grid, Enter picks, and typing goes back to the search.
                Emoji have a skin tone button beside the search and a row of buttons that jump to each section.
                Monogram takes up to three letters or digits in any script.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex direction="row" gap="full" wrap>
                    <PaperInput type="symbol" label="Icon" value={symbol()} onChange={(e) => setSymbol(e.currentTarget.value)} />
                    <PaperInput type="symbol" label="Badge" defaultValue="emoji:🦊" />
                    <PaperInput type="symbol" label="Team" defaultValue="monogram:PB" />
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`const [symbol, setSymbol] = createSignal("dns");

<PaperInput type="symbol" label="Icon"
    value={symbol()} onChange={(e) => setSymbol(e.currentTarget.value)} />

<PaperInput type="symbol" label="Badge" defaultValue="emoji:🦊" />`}
            </PaperCode>
            <PaperText preset="body" as="p">
                A pick fires <PaperCode>onInput</PaperCode> and then <PaperCode>onChange</PaperCode> once, and closes the picker.
                The field renders as a combobox button with a hidden <PaperCode>input</PaperCode> carrying the symbol (such as <PaperCode>"dns"</PaperCode>, <PaperCode>"emoji:🦊"</PaperCode>, or <PaperCode>"monogram:PB"</PaperCode>), so <PaperCode>e.currentTarget.value</PaperCode> and forms read it at any time.
                A field showing an icon or emoji loads that list on mount to look up its name; the other list loads the first time its tab opens. A value that is not a symbol or a known icon name is drawn as wrong.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="props">Props</PaperText>
            <PaperText preset="body" as="p">
                PaperInputProps extends <PaperCode>JSX.InputHTMLAttributes&lt;HTMLInputElement&gt;</PaperCode> without <PaperCode>ref</PaperCode>.
                Props not listed here, such as <PaperCode>placeholder</PaperCode>, <PaperCode>name</PaperCode>, <PaperCode>autocomplete</PaperCode>, <PaperCode>required</PaperCode>, <PaperCode>maxlength</PaperCode>, and <PaperCode>onKeyDown</PaperCode>, land on the <PaperCode>input</PaperCode> or <PaperCode>textarea</PaperCode> itself (for <PaperCode>type="color"</PaperCode> and <PaperCode>type="symbol"</PaperCode>, <PaperCode>name</PaperCode> and <PaperCode>form</PaperCode> go on the hidden <PaperCode>input</PaperCode> and the rest on the combobox button).{" "}
                <PaperCode>class</PaperCode> and <PaperCode>classList</PaperCode> land on the wrapper.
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
                        <td><PaperCode>label</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default</td>
                        <td>The field's name, drawn in a notch of the top border. It is linked to the input with <PaperCode>for</PaperCode>; an <PaperCode>id</PaperCode> is generated when you set none.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>value</PaperCode></td>
                        <td><PaperCode>string | number</PaperCode></td>
                        <td>No default (uncontrolled)</td>
                        <td>The text, converted to a string. When set, the field follows it. See Controlled fields for when an edit the parent does not take goes back.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>defaultValue</PaperCode></td>
                        <td><PaperCode>string | number</PaperCode></td>
                        <td><PaperCode>""</PaperCode></td>
                        <td>Initial text of an uncontrolled field.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>type</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td><PaperCode>"text"</PaperCode></td>
                        <td>The input type, such as <PaperCode>"password"</PaperCode>, <PaperCode>"number"</PaperCode>, or <PaperCode>"url"</PaperCode>. <PaperCode>"color"</PaperCode> and <PaperCode>"symbol"</PaperCode> open a picker; see <PaperLink href="#color">Color</PaperLink> and <PaperLink href="#symbol">Symbol</PaperLink>. Ignored when multiline.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>alpha</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>Adds the opacity slider and two hex digits to a color field.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>presets</PaperCode></td>
                        <td><PaperCode>readonly string[]</PaperCode></td>
                        <td>PaperUI role colors and their deep shades</td>
                        <td>Replaces the theme colors with your hex colors. An empty array hides the swatches.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>icon</PaperCode></td>
                        <td><PaperCode>JSX.Element | string</PaperCode></td>
                        <td>No default</td>
                        <td>A leading icon: a string is a Material icon name. A color field shows its swatch here instead, and a symbol field its symbol.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>size</PaperCode></td>
                        <td><PaperCode>"small" | "medium" | "large"</PaperCode></td>
                        <td><PaperCode>"medium"</PaperCode></td>
                        <td>The field's height: 32, 40, or 48 pixels, the same as a PaperButton of that size, so a field and the button beside it line up. Small has smaller text, for toolbars and command rows. A multiline field keeps the size's text and grows with its rows.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>fullWidth</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Fills the container. Without it a single-line field is as wide as its content. A multiline field always fills the container.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>action</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>One control beside the field, such as a <PaperCode>Choose…</PaperCode> button. It lines up with the field's border, with or without a label, and <PaperCode>error</PaperCode> still goes under the field.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>error</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default</td>
                        <td>What is wrong with the value, said under the field. It draws the error styling, sets <PaperCode>aria-invalid</PaperCode>, and adds the message to the field's <PaperCode>aria-describedby</PaperCode>, after any of your own.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>invalid</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default</td>
                        <td>Forces the error styling and <PaperCode>aria-invalid</PaperCode> on or off, with no words. When set, <PaperCode>validate</PaperCode> is not consulted. A field with something to say uses <PaperCode>error</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>validate</PaperCode></td>
                        <td><PaperCode>(value: string) =&gt; boolean</PaperCode></td>
                        <td>No default</td>
                        <td>Return <PaperCode>true</PaperCode> for a valid value. A <PaperCode>false</PaperCode> result draws the error styling and sets <PaperCode>aria-invalid</PaperCode>. It runs on every change, including the initial value.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>disabled</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Disables the field and dims it.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onInput</PaperCode>, <PaperCode>onChange</PaperCode></td>
                        <td>Native event handlers</td>
                        <td>No default</td>
                        <td>Receive the native event. <PaperCode>onInput</PaperCode> fires per keystroke, <PaperCode>onChange</PaperCode> on commit (blur or Enter).</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onBlur</PaperCode></td>
                        <td>Native event handler</td>
                        <td>No default</td>
                        <td>Receives the native event, with the text the person left in the field. Return a promise to have a controlled field wait for it.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>ref</PaperCode></td>
                        <td>Solid ref</td>
                        <td>No default</td>
                        <td>An element variable or a callback that receives the input, the textarea when multiline, or the combobox button for color and symbol fields.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>multiline</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (single line)</td>
                        <td>Renders a textarea. Every other prop behaves the same, except the input-only ones: <PaperCode>type</PaperCode>, <PaperCode>min</PaperCode>, <PaperCode>max</PaperCode>, <PaperCode>step</PaperCode>, <PaperCode>pattern</PaperCode>, and <PaperCode>size</PaperCode> have no effect.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>rows</PaperCode></td>
                        <td><PaperCode>number</PaperCode></td>
                        <td><PaperCode>4</PaperCode></td>
                        <td>Visible rows when multiline. Ignored otherwise.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>resize</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default</td>
                        <td>A multiline field resizes vertically unless this is <PaperCode>false</PaperCode>, which removes the handle.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>codeLength</PaperCode></td>
                        <td><PaperCode>number</PaperCode></td>
                        <td>No default</td>
                        <td>Draws a one-time code field: a box a digit, backed by one input with a numeric keypad and one-time-code autofill. Anything that isn't a digit is dropped, so a pasted <PaperCode>123 456</PaperCode> fills every box. <PaperCode>label</PaperCode> becomes its accessible name.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>id</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default</td>
                        <td>Set on the input. With a <PaperCode>label</PaperCode> and no <PaperCode>id</PaperCode>, one is generated.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>The outer <PaperCode>div</PaperCode> holds the field and its error under it. It takes <PaperCode>class</PaperCode>, so a class that widens it widens the field, and it carries <PaperCode>data-invalid</PaperCode> and <PaperCode>data-disabled</PaperCode> ("true" or "false") for styling and tests.</li>
                <li>An <PaperCode>error</PaperCode> wraps within the field's width. The field keeps its element and focus as the error comes and goes.</li>
                <li>A field with no <PaperCode>label</PaperCode> has no accessible name of its own. Give it an <PaperCode>aria-label</PaperCode> or an <PaperCode>id</PaperCode> that a <PaperCode>label</PaperCode> element points at.</li>
                <li>Validation is visual. A field that fails <PaperCode>validate</PaperCode> still submits and still fires its events, so check the value again before you act on it, and say what is wrong with <PaperCode>error</PaperCode>.</li>
                <li>The browser's own constraints, such as <PaperCode>required</PaperCode> and <PaperCode>pattern</PaperCode>, also draw the error styling when they fail.</li>
                <li>In a <PaperLink href="/docs/paperui/papersettinglist/">PaperSettingList</PaperLink>, a named field without <PaperCode>value</PaperCode> takes its value from the list's record.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="controlled-fields">Controlled fields</PaperText>
            <PaperText preset="body" as="p">
                A field with <PaperCode>value</PaperCode> shows what its parent holds. Typing is never undone: a parent that takes or reshapes each keystroke answers through <PaperCode>value</PaperCode> from <PaperCode>onInput</PaperCode>.
                When the person commits an edit, <PaperCode>onChange</PaperCode> and then <PaperCode>onBlur</PaperCode> read what they typed. The parent then has until the next task to answer, or until a promise either handler returned settles.
                If it still holds another value then, the field goes back to it, unless the person has typed again.
            </PaperText>
            <PaperCode block language="tsx">
{`<PaperInput
    label="Server name"
    value={settings().name}
    onBlur={(e) => saveName(e.currentTarget.value)}
/>`}
            </PaperCode>
            <PaperText preset="body" as="p">
                <PaperCode>saveName</PaperCode> returns its promise, so a save that takes a moment never shows the old name in between.
                Read a controlled field's text in its handlers, not later from the element: once the edit is left, the element shows the parent's value. A field whose parent only gives a starting text takes <PaperCode>defaultValue</PaperCode>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="examples">Examples</PaperText>
            <PaperText preset="subheader" as="h3" id="icon-and-size">Icon, size, and full width</PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex direction="column" gap="full">
                    <PaperInput icon="search" placeholder="Search" fullWidth />
                    <PaperInput size="small" icon="chevron_right" placeholder="Command" fullWidth />
                    <PaperInput label="Disabled" disabled defaultValue="Text" fullWidth />
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperFlex direction="column" gap="full">
    <PaperInput icon="search" placeholder="Search" fullWidth />
    <PaperInput size="small" icon="chevron_right" placeholder="Command" fullWidth />
    <PaperInput label="Disabled" disabled defaultValue="Text" fullWidth />
</PaperFlex>`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="validation">Validation</PaperText>
            <PaperText preset="body" as="p">
                Say what is wrong with <PaperCode>error</PaperCode>: a rule the text breaks, or the reason a save of this field was refused.
                Never write the reason as red text of your own next to the field.{" "}
                <PaperCode>validate</PaperCode> marks a rule on the text with no words, and <PaperCode>invalid</PaperCode> a verdict you already hold.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex direction="column" gap="full">
                    <PaperInput label="Port" defaultValue="80000" error="Ports go up to 65535." fullWidth />
                    <PaperInput label="Name" defaultValue="Survival" error="Another world is called Survival." fullWidth />
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`const [port, setPort] = createSignal("80000");
const portError = () => (Number(port()) > 65535 ? "Ports go up to 65535." : undefined);

<PaperInput label="Port" value={port()} onInput={(e) => setPort(e.currentTarget.value)} error={portError()} fullWidth />`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="multiline">Multiline</PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperInput label="Notes" multiline rows={3} placeholder="Text" />
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperInput label="Notes" multiline rows={3} placeholder="Text" />`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="action">With an action</PaperText>
            <PaperCard>
                <PaperInput label="Folder" fullWidth placeholder="Folder" error="Choose an empty folder." action={<PaperButton>Choose…</PaperButton>} />
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperInput
    label="Folder"
    fullWidth
    error="Choose an empty folder."
    action={<PaperButton>Choose…</PaperButton>}
/>`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="code">Verification code</PaperText>
            <PaperText preset="body" as="p">
                Set <PaperCode>codeLength</PaperCode> for a code someone copies from an email or a text. It reads the same as any field to the keyboard, a screen reader, and a password manager.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperInput label="Code" codeLength={6} value={code()} onInput={(e) => setCode(e.currentTarget.value)} />
            </PaperCard>
            <PaperCode block language="tsx">
{`const [code, setCode] = createSignal("");

<PaperInput label="Code" codeLength={6} value={code()} onInput={(e) => setCode(e.currentTarget.value)} />`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="secrets">Secrets</PaperText>
            <PaperText preset="body" as="p">
                Use <PaperCode>type="password"</PaperCode> for a token or password, and store the submitted value with <PaperLink href="/docs/paperapi/secrets/">secretsApi</PaperLink>, never in the panel's config.
            </PaperText>
            <PaperCode block language="tsx">
{`import { PaperInput } from "@mileniumhq/paperui";

export function TokenField(props: { save: (token: string) => void }) {
    return (
        <PaperInput
            label="Token"
            type="password"
            autocomplete="off"
            fullWidth
            onChange={(e) => props.save(e.currentTarget.value)}
        />
    );
}`}
            </PaperCode>
        </PaperFlex>
    );
}
