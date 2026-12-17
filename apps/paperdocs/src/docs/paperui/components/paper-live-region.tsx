import { PaperCode, PaperFlex, PaperTable, PaperText, PaperTextList } from "@mileniumhq/paperui";

export default function PaperLiveRegionDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperLiveRegion</PaperText>
            <PaperText preset="body" as="p">
                PaperLiveRegion reads its text aloud to screen readers when it changes, and draws nothing.
                Use it to announce what happened after an action with no visible message, such as "Button moved up" in an editor.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                Keep one region on the page and change its children. A region that mounts with its text already in it is not read.
            </PaperText>
            <PaperCode block language="tsx">
{`import { PaperLiveRegion } from "@mileniumhq/paperui";
import { createSignal } from "solid-js";

export function Example() {
    const [said, setSaid] = createSignal("");
    // call setSaid("Button moved up") after the move
    return <PaperLiveRegion>{said()}</PaperLiveRegion>;
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="props">Props</PaperText>
            <PaperText preset="body" as="p">
                PaperLiveRegionProps extends <PaperCode>JSX.HTMLAttributes&lt;HTMLDivElement&gt;</PaperCode>.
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
                        <td><PaperCode>politeness</PaperCode></td>
                        <td><PaperCode>"polite" | "assertive"</PaperCode></td>
                        <td><PaperCode>"polite"</PaperCode></td>
                        <td>Polite waits for the screen reader to finish. Assertive interrupts it: keep it for errors.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>The region is one pixel, clipped, so screen readers treat it as on the page. A zero-size region can be skipped.</li>
                <li>It reads the whole text each time, not just what changed.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
