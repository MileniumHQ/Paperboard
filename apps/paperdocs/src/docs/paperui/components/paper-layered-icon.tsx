import {
    PaperCard,
    PaperCode,
    PaperFlex,
    PaperLayeredIcon,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PaperLayeredIconDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperLayeredIcon</PaperText>
            <PaperText preset="body" as="p">
                PaperLayeredIcon draws an icon in Paperboard's stacked style at app-icon size.
                Inside a button or link it moves as PaperEffect does: the front tile lifts off the back one on hover and presses down onto it.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex direction="row" gap="double">
                    <PaperLayeredIcon src="/paperui.png" />
                    <PaperLayeredIcon>terminal</PaperLayeredIcon>
                    <PaperLayeredIcon dotted>add</PaperLayeredIcon>
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`import { PaperFlex, PaperLayeredIcon } from "@mileniumhq/paperui";

export function Example() {
    return (
        <PaperFlex direction="row" gap="double">
            <PaperLayeredIcon src="./branding/icon.png" />
            <PaperLayeredIcon>terminal</PaperLayeredIcon>
            <PaperLayeredIcon dotted>add</PaperLayeredIcon>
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
                        <td><PaperCode>src</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default</td>
                        <td>A picture in the stacked style, such as a panel's icon. Its front tile is cut from its back tile, so the two can move apart.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>children</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>A Material icon name, drawn on the front tile without <PaperCode>src</PaperCode>, or when its picture can't be loaded.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>dotted</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Without <PaperCode>src</PaperCode>: an outline in place of the front tile, for an empty place to fill.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>size</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td><PaperCode>84px</PaperCode></td>
                        <td>Any CSS length. The custom property <PaperCode>--paper-layered-icon-size</PaperCode>, on or above the icon, sets it too.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>The motion belongs to the <PaperCode>button</PaperCode> or <PaperCode>a</PaperCode> the icon is a direct child of, so the whole control drives it. On its own the icon is still.</li>
                <li>A picture is cut to the stacked shape, so a full-bleed square loses the two corners that shape leaves empty.</li>
                <li>Its picture loads when it nears the view, so a long list of icons costs only what is on screen.</li>
                <li>Under reduced motion the tiles stay put.</li>
                <li>It is decorative. Name the control it sits in.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
