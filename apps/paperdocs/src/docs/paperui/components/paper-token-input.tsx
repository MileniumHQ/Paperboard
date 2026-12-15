import { createSignal } from "solid-js";
import {
    PaperCard,
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTokenInput,
    type PaperTokenText,
} from "@mileniumhq/paperui";

const OPTIONS = [
    { token: "players", description: "Number" },
    { token: "status", description: "Text" },
    { token: "uptime", description: "Text" },
];

export default function PaperTokenInputDoc() {
    const [title, setTitle] = createSignal<PaperTokenText>([{ text: "Online: " }, { token: "players" }]);
    const [note, setNote] = createSignal<PaperTokenText>([{ text: "The server is " }, { token: "status" }, { text: ".\nUp for " }, { token: "uptime" }, { text: "." }]);

    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperTokenInput</PaperText>
            <PaperText preset="body" as="p">
                PaperTokenInput is a text field whose text can hold tokens: named things shown in place, such as a value a page fills in later.
                A token is one character of the text. The caret steps over it, a selection takes it whole, Backspace removes it, and copy, paste and undo keep it.
                Typing <PaperCode>{"{"}</PaperCode> lists the tokens to put in.
                For plain text, use <PaperLink href="/docs/paperui/paperinput/">PaperInput</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                The text is a list of segments, each <PaperCode>{"{ text }"}</PaperCode> or <PaperCode>{"{ token }"}</PaperCode>.{" "}
                <PaperCode>value</PaperCode> is required and the field keeps no state of its own: write each new text back in <PaperCode>onChange</PaperCode>.{" "}
                <PaperCode>options</PaperCode> are the tokens <PaperCode>{"{"}</PaperCode> offers, and a token in the text that isn't one of them is struck through.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex width="field-wide">
                    <PaperTokenInput fullWidth label="Title" value={title()} options={OPTIONS} onChange={setTitle} />
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`import { createSignal } from "solid-js";
import { PaperFlex, PaperTokenInput, type PaperTokenText } from "@mileniumhq/paperui";

const OPTIONS = [
    { token: "players", description: "Number" },
    { token: "status", description: "Text" },
    { token: "uptime", description: "Text" },
];

export function Example() {
    const [title, setTitle] = createSignal<PaperTokenText>([{ text: "Online: " }, { token: "players" }]);

    return (
        <PaperFlex width="field-wide">
            <PaperTokenInput fullWidth label="Title" value={title()} options={OPTIONS} onChange={setTitle} />
        </PaperFlex>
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
                        <td><PaperCode>PaperTokenSegment[]</PaperCode></td>
                        <td>required</td>
                        <td>The text, as <PaperCode>{"{ text }"}</PaperCode> and <PaperCode>{"{ token }"}</PaperCode> segments.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onChange</PaperCode></td>
                        <td><PaperCode>(value: PaperTokenText) =&gt; void</PaperCode></td>
                        <td>required</td>
                        <td>Each edit, as the whole new text.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>options</PaperCode></td>
                        <td><PaperCode>PaperTokenOption[]</PaperCode></td>
                        <td>required</td>
                        <td>The tokens <PaperCode>{"{"}</PaperCode> offers: <PaperCode>token</PaperCode>, and optionally a <PaperCode>label</PaperCode> it shows, a <PaperCode>description</PaperCode> and an <PaperCode>icon</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>label</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>none</td>
                        <td>The field's name, in a notch of its border as PaperInput's.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>placeholder</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>none</td>
                        <td>Shown while the field is empty.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>multiline</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>Enter starts a new line. Without it, the text is one line wrapped to the field's width, and a pasted line break becomes a space.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>color</PaperCode></td>
                        <td><PaperCode>PaperColor</PaperCode></td>
                        <td><PaperCode>"primary"</PaperCode></td>
                        <td>The tokens' color.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>emptyText</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>"Nothing to add yet"</td>
                        <td>What the list says when there are no options.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>listLabel</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>none</td>
                        <td>The list's name for screen readers.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>fullWidth</PaperCode>, <PaperCode>disabled</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>As on PaperInput.</td>
                    </tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                Copying keeps tokens for other token fields and gives everything else plain text, with each token as <PaperCode>{"{token}"}</PaperCode>.
                Text pasted from elsewhere stays text. <PaperCode>tokensToPlainText</PaperCode> writes a text the same way.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="examples">Examples</PaperText>
            <PaperText preset="subheader" as="h3" id="multiline">Several lines in another color</PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex width="field-wide">
                    <PaperTokenInput fullWidth multiline label="Note" color="success" value={note()} options={OPTIONS} onChange={setNote} />
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperTokenInput fullWidth multiline label="Note" color="success" value={note()} options={OPTIONS} onChange={setNote} />`}
            </PaperCode>
        </PaperFlex>
    );
}
