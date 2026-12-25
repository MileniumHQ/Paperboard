import { createSignal } from "solid-js";
import {
    PaperCard,
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperStyledInput,
    PaperTable,
    PaperText,
    writeAnsi,
} from "@mileniumhq/paperui";

const COLORS = [
    { name: "Gold", color: "#ffaa00" },
    { name: "Green", color: "#55ff55" },
    { name: "Aqua", color: "#55ffff" },
    { name: "Red", color: "#ff5555" },
];

export default function PaperStyledInputDoc() {
    const [message, setMessage] = createSignal(writeAnsi([
        { text: "Birch Hollow", look: { bold: true, color: "#ffaa00" } },
        { text: "\nA calm survival world", look: {} },
    ]));

    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperStyledInput</PaperText>
            <PaperText preset="body" as="p">
                PaperStyledInput is a text field whose words can look different: bold, italic, underlined, struck through, or in a color.
                The buttons above it change what is selected, or what is typed next. Undo, copy and paste work as in any field.
                For plain text, use <PaperLink href="/docs/paperui/paperinput/">PaperInput</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                The text is one string with ANSI codes for its looks, which{" "}
                <PaperCode>readAnsi</PaperCode> turns into runs you can work with and <PaperCode>writeAnsi</PaperCode> turns back.{" "}
                <PaperCode>ansiStyle</PaperCode> gives a run's look as CSS.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperStyledInput label="Message" lines={2} maxLength={256} colors={COLORS} value={message()} onInput={setMessage} />
            </PaperCard>
            <PaperCode block language="tsx">
{`import { createSignal } from "solid-js";
import { PaperStyledInput } from "@mileniumhq/paperui";

const COLORS = [
    { name: "Gold", color: "#ffaa00" },
    { name: "Green", color: "#55ff55" },
];

export function Example() {
    const [message, setMessage] = createSignal("");

    return (
        <PaperStyledInput
            label="Message"
            lines={2}
            maxLength={256}
            colors={COLORS}
            value={message()}
            onInput={setMessage}
        />
    );
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="props">Props</PaperText>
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
                        <td><PaperCode>value</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>required</td>
                        <td>The text, with ANSI codes for its looks. The field takes it over when it changes.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onInput</PaperCode></td>
                        <td><PaperCode>(value: string) =&gt; void</PaperCode></td>
                        <td>none</td>
                        <td>Called with the text at each change.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>label</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>none</td>
                        <td>What the field is for, to a screen reader.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>lines</PaperCode></td>
                        <td><PaperCode>number</PaperCode></td>
                        <td>any number</td>
                        <td>The most lines. A pasted line too many joins the one before it.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>maxLength</PaperCode></td>
                        <td><PaperCode>number</PaperCode></td>
                        <td>any number</td>
                        <td>The most characters, without line breaks.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>colors</PaperCode></td>
                        <td><PaperCode>PaperStyledColor[]</PaperCode></td>
                        <td>none</td>
                        <td>The colors it offers, each with a <PaperCode>name</PaperCode> and a <PaperCode>color</PaperCode> as <PaperCode>"#rrggbb"</PaperCode>. With <PaperCode>light</PaperCode> and <PaperCode>dark</PaperCode>, it is drawn as those on each theme.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>defaultColor</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>the text color</td>
                        <td>What words without a color have, as one of <PaperCode>colors</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>formats</PaperCode></td>
                        <td><PaperCode>PaperStyledFormat[]</PaperCode></td>
                        <td>all but <PaperCode>"hidden"</PaperCode></td>
                        <td>The looks it offers besides colors: <PaperCode>"bold"</PaperCode>, <PaperCode>"italic"</PaperCode>, <PaperCode>"underline"</PaperCode>, <PaperCode>"strikethrough"</PaperCode> and <PaperCode>"hidden"</PaperCode>, for programs that can show that something is there but not what it says. An empty array offers none.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>autofocus</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>Puts the caret at the end of the text when it is mounted.</td>
                    </tr>
                </tbody>
            </PaperTable>
        </PaperFlex>
    );
}
