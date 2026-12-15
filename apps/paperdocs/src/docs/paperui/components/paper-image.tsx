import {
    PaperCard,
    PaperCode,
    PaperFlex,
    PaperImage,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PaperImageDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperImage</PaperText>
            <PaperText preset="body" as="p">
                PaperImage shows a picture with rounded corners. A press opens it larger, over the whole screen, in the same viewer as <PaperLink href="/docs/paperui/paperpreview/">PaperPreviewModal</PaperLink>.
                Use it for screenshots, photos, and pictures on a page. For a person's or app's picture, use <PaperLink href="/docs/paperui/paperavatar/">PaperAvatar</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                Pass <PaperCode>src</PaperCode> and an <PaperCode>alt</PaperCode> that says what the picture shows.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperImage src="/paperboard.png" alt="The Paperboard logo" />
            </PaperCard>
            <PaperCode block language="tsx">
{`import { PaperImage } from "@mileniumhq/paperui";

export function Example() {
    return <PaperImage src="/paperboard.png" alt="The Paperboard logo" />;
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="props">Props</PaperText>
            <PaperText preset="body" as="p">
                PaperImageProps extends <PaperCode>JSX.HTMLAttributes&lt;HTMLSpanElement&gt;</PaperCode> without <PaperCode>onClick</PaperCode> and <PaperCode>onError</PaperCode>.
                Other props land on the root <PaperCode>span</PaperCode>.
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
                        <td><PaperCode>src</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default (required)</td>
                        <td>The picture's address: a URL, a <PaperCode>blob:</PaperCode> URL, or a <PaperCode>data:</PaperCode> URL.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>alt</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default (required)</td>
                        <td>What the picture shows, for people who can't see it.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>name</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>The <PaperCode>alt</PaperCode></td>
                        <td>The title over the larger view.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>preview</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>true</PaperCode></td>
                        <td>A press opens the larger view. Off, the picture is plain.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>fullWidth</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Fills the container's width, keeping the picture's shape.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onError</PaperCode></td>
                        <td><PaperCode>(message: string) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>Called when the picture can't be drawn.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>The picture is a button named "Open … larger". The larger view closes with Escape or Close, and focus goes back to the picture.</li>
                <li>A picture that can't be drawn shows a dashed tile that says so, in its place. A new <PaperCode>src</PaperCode> tries again.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
