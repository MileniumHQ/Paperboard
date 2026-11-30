import { createSignal } from "solid-js";
import {
    PaperCard,
    PaperCode,
    PaperComputerSelect,
    PaperFlex,
    PaperInput,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

const COMPUTERS = [
    { id: "desktop", name: "Desktop", isThis: true, status: "connected" },
    { id: "workshop", name: "Workshop", isThis: false, status: "connected" },
    { id: "studio", name: "Studio", isThis: false, status: "off" },
] as const;

export default function PaperComputerSelectDoc() {
    const [computer, setComputer] = createSignal("desktop");
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperComputerSelect</PaperText>
            <PaperText preset="body" as="p">
                PaperComputerSelect lists the computers and chooses the one something new runs on. Put it below the new thing's name.
                It takes the computers <PaperLink href="/docs/paperapi/computers/">everywhere</PaperLink> lists.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex direction="column" gap="full" fullWidth>
                    <PaperInput fullWidth label="Server name" />
                    <PaperComputerSelect label="Runs on" computers={COMPUTERS} value={computer()} onValueChange={setComputer} />
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperInput fullWidth label="Server name" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
<PaperComputerSelect label="Runs on" computers={computers()} value={computer()} onValueChange={setComputer} />`}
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
                        <td><PaperCode>computers</PaperCode></td>
                        <td><PaperCode>{"readonly { id, name, isThis, status }[]"}</PaperCode></td>
                        <td>No default (required)</td>
                        <td>The computers, as PaperAPI lists them.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>value</PaperCode></td>
                        <td><PaperCode>string | undefined</PaperCode></td>
                        <td>No default (required)</td>
                        <td>The chosen computer's id.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onValueChange</PaperCode></td>
                        <td><PaperCode>(id: string) =&gt; void</PaperCode></td>
                        <td>No default (required)</td>
                        <td>A computer was chosen.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>label</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td><PaperCode>"Computer"</PaperCode></td>
                        <td>The heading over the list.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>disabled</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>No computer can be chosen.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>With one computer it shows nothing.</li>
                <li>A computer that isn't connected can't be chosen, and says why under its name.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="icon">Icon</PaperText>
            <PaperText preset="body" as="p">
                <PaperCode>{"computerIcon({ name, isThis })"}</PaperCode> is a computer's icon, for anywhere else one is shown.
                This computer is a computer glyph, and another is its name's first two letters.
                A <PaperLink href="/docs/paperui/papermediacard/">PaperMediaCard</PaperLink> says its computer in its <PaperCode>overline</PaperCode>, with the <PaperCode>computer</PaperCode> glyph.
            </PaperText>
        </PaperFlex>
    );
}
