import {
    PaperBreadcrumbs,
    PaperCard,
    PaperCode,
    PaperFlex,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PaperBreadcrumbsDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperBreadcrumbs</PaperText>
            <PaperText preset="body" as="p">
                PaperBreadcrumbs says where the person is, from the page or dialog inward, on one line.
                PaperPageBar, PaperSlidePage and PaperModal draw it in their bars.
                A crumb that is added slides in from the one before it, and fades back once it is gone.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperBreadcrumbs title="Server" crumbs={["Players", "Sam"]} onSelect={() => undefined} />
            </PaperCard>
            <PaperCode block language="tsx">
{`import { PaperBreadcrumbs } from "@mileniumhq/paperui";

export function Example(props: { onSelect: (index: number) => void }) {
    return <PaperBreadcrumbs title="Server" crumbs={["Players", "Sam"]} onSelect={props.onSelect} />;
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
                        <td><PaperCode>title</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default (required)</td>
                        <td>Where the trail starts.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>crumbs</PaperCode></td>
                        <td><PaperCode>readonly string[]</PaperCode></td>
                        <td>No default</td>
                        <td>The places after it, outermost first. The last is where the person is.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onSelect</PaperCode></td>
                        <td><PaperCode>(index: number) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>Makes every place but the last a button back to it. It gets -1 for the title, else the crumb's index.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>canSelect</PaperCode></td>
                        <td><PaperCode>(index: number) =&gt; boolean</PaperCode></td>
                        <td>Every one but the last</td>
                        <td>Which of them are buttons.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>size</PaperCode></td>
                        <td><PaperCode>"medium" | "large"</PaperCode></td>
                        <td><PaperCode>"medium"</PaperCode></td>
                        <td>The title's size.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>titleId</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default</td>
                        <td>The id of the title's element, for <PaperCode>aria-labelledby</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>class</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default</td>
                        <td>Added to the trail.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>The last place keeps its whole name, up to most of the line. The ones before it shorten with an ellipsis.</li>
                <li>On a phone, a trail of three or more places after the title shows the title, “…” and the last. “…” opens a menu of the places between.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
