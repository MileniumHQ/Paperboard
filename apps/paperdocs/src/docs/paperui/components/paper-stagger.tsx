import {
    PaperBadge,
    PaperCard,
    PaperCode,
    PaperFlex,
    PaperStagger,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PaperStaggerDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperStagger</PaperText>
            <PaperText preset="body" as="p">
                PaperStagger lets its children in one after another, such as the icons of a launcher.
                It is a <PaperCode>div</PaperCode> around them that you lay out with your own class or style. The children keep theirs.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperStagger style={{ display: "flex", gap: "12px" }} step={80}>
                    <PaperBadge>One</PaperBadge>
                    <PaperBadge>Two</PaperBadge>
                    <PaperBadge>Three</PaperBadge>
                </PaperStagger>
            </PaperCard>
            <PaperCode block language="tsx">
{`import { PaperBadge, PaperStagger } from "@mileniumhq/paperui";

export function Example() {
    return (
        <PaperStagger style={{ display: "flex", gap: "12px" }} step={80}>
            <PaperBadge>One</PaperBadge>
            <PaperBadge>Two</PaperBadge>
            <PaperBadge>Three</PaperBadge>
        </PaperStagger>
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
                        <td><PaperCode>as</PaperCode></td>
                        <td><PaperCode>ValidComponent</PaperCode></td>
                        <td><PaperCode>"div"</PaperCode></td>
                        <td>The element or component around the children, such as PaperMediaCardGroup. PaperStagger takes its props too, such as <PaperCode>minCardWidth</PaperCode>. It must pass on <PaperCode>class</PaperCode> and <PaperCode>style</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>motion</PaperCode></td>
                        <td><PaperCode>"rise" | "pop" | "fade"</PaperCode></td>
                        <td><PaperCode>"rise"</PaperCode></td>
                        <td>How each child arrives: coming up from below, growing, or only fading.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>step</PaperCode></td>
                        <td><PaperCode>number</PaperCode></td>
                        <td><PaperCode>40</PaperCode></td>
                        <td>Milliseconds between one child and the next.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>delay</PaperCode></td>
                        <td><PaperCode>number</PaperCode></td>
                        <td><PaperCode>0</PaperCode></td>
                        <td>Milliseconds before the first child.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>style</PaperCode></td>
                        <td><PaperCode>JSX.CSSProperties | string</PaperCode></td>
                        <td>No default</td>
                        <td>Lays the children out.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>It plays when it first shows, and again each time it comes back from <PaperCode>display: none</PaperCode>.</li>
                <li>The first 25 children each take a full step. Those after share six steps more, so a long list is never held back.</li>
                <li>Every child must be an element. Text between them is not animated.</li>
                <li>Under reduced motion the children are there at once, with no wait.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
