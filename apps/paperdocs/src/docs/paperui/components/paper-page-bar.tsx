import {
    PaperCard,
    PaperCode,
    PaperFlex,
    PaperPageBar,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PaperPageBarDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperPageBar</PaperText>
            <PaperText preset="body" as="p">
                PaperPageBar is the bar over an opened page: Back, the page's icon, and its title with where the person is inside it.
                PaperSlidePage draws it for you. Use it yourself over a page that opens some other way.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperPageBar title="Server" icon="dns" crumbs={["Players", "Sam"]} onBack={() => undefined} />
            </PaperCard>
            <PaperCode block language="tsx">
{`import { PaperPageBar } from "@mileniumhq/paperui";

export function Example(props: { onBack: () => void }) {
    return <PaperPageBar title="Server" icon="dns" crumbs={["Players", "Sam"]} onBack={props.onBack} />;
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
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default (required)</td>
                        <td>The page's name.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onBack</PaperCode></td>
                        <td><PaperCode>() =&gt; void</PaperCode></td>
                        <td>No default (required)</td>
                        <td>Called when Back is pressed.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>crumbs</PaperCode></td>
                        <td><PaperCode>string[]</PaperCode></td>
                        <td>No default</td>
                        <td>Where the person is inside the page, outermost first. The last is kept whole and the others shorten.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>icon</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>A Material icon name, or an element.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>dense</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Smaller text and buttons and no height of its own, for a window's title bar.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>slim</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>A smaller title at the bar's own height, as an app's top-level page has.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>children</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>Controls at the bar's end.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>noSwipeBack</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>A swipe that starts on the bar is not the page's own swipe back.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>class</PaperCode>, <PaperCode>style</PaperCode>, <PaperCode>onPointerDown</PaperCode></td>
                        <td></td>
                        <td>No default</td>
                        <td>Land on the bar's <PaperCode>header</PaperCode>.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>The title and the crumbs stay on one line and shorten with an ellipsis.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
