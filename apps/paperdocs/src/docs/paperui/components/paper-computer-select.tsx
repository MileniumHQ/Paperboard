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
    { id: "desktop", name: "Desktop", icon: "monitor", status: "connected" },
    { id: "workshop", name: "Workshop", icon: "laptop_mac", status: "connected" },
    { id: "studio", name: "Studio", icon: "dns", status: "off" },
] as const;

export default function PaperComputerSelectDoc() {
    const [computer, setComputer] = createSignal("desktop");
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperComputerSelect</PaperText>
            <PaperText preset="body" as="p">
                PaperComputerSelect chooses a computer: the one something new runs on, below the new thing's name, or the one a list shows things of, above the list.
                It takes the computers <PaperLink href="/docs/paperapi/computers/">everywhere</PaperLink> lists.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex direction="column" gap="full" fullWidth>
                    <PaperInput fullWidth label="Server name" />
                    <PaperComputerSelect fullWidth computers={COMPUTERS} value={computer()} onValueChange={setComputer} />
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperInput fullWidth label="Server name" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
<PaperComputerSelect fullWidth computers={computers()} value={computer()} onValueChange={setComputer} />`}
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
                        <td><PaperCode>{"readonly { id, name, icon, status }[]"}</PaperCode></td>
                        <td>No default (required)</td>
                        <td>The computers, as PaperAPI lists them. Each shows its icon.</td>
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
                        <td>The name in its border.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>disabled</PaperCode>, <PaperCode>fullWidth</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>As on <PaperLink href="/docs/paperui/paperselectmenu/">PaperSelectMenu</PaperLink>.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>With one computer it shows nothing.</li>
                <li>A computer that isn't connected can't be chosen, and says why under its name.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
