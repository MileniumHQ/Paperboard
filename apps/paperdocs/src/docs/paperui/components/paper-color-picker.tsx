import { createSignal } from "solid-js";
import {
    PaperCard,
    PaperCode,
    PaperColorPicker,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

const SWATCHES = ["#217bf4", "#8a3feb", "#059a46", "#e66006", "#d82aaf", "#039b8c"];

export default function PaperColorPickerDoc() {
    const [color, setColor] = createSignal("#217bf4");
    const [shown, setShown] = createSignal("#217bf4");

    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperColorPicker</PaperText>
            <PaperText preset="body" as="p">
                PaperColorPicker picks any color: a square for saturation and brightness, a bar for the hue, the color as hex to read or type, and quick picks under them.
                Use it where someone chooses their own color, such as a theme's accent.
                For a few fixed colors, a row of <PaperLink href="/docs/paperui/papercolorchip/">PaperColorChip</PaperLink> is enough.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                The picker doesn't keep the color itself. Pass <PaperCode>value</PaperCode> from a signal and set it in <PaperCode>onChange</PaperCode>.
                A drag reports each step through <PaperCode>onInput</PaperCode>, so show a drag as it goes there and save once in <PaperCode>onChange</PaperCode>.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex direction="column" gap="full" maxWidth="field-wide">
                    <PaperColorPicker value={color()} swatches={SWATCHES} onInput={setShown} onChange={(value) => { setShown(value); setColor(value); }} />
                    <PaperText preset="hint">Showing {shown()}, saved {color()}</PaperText>
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`import { createSignal } from "solid-js";
import { PaperColorPicker } from "@mileniumhq/paperui";

const SWATCHES = ["#217bf4", "#8a3feb", "#059a46", "#e66006", "#d82aaf", "#039b8c"];

export function Example() {
    const [color, setColor] = createSignal("#217bf4");

    return <PaperColorPicker value={color()} swatches={SWATCHES} onChange={setColor} />;
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="props">Props</PaperText>
            <PaperText preset="body" as="p">
                PaperColorPickerProps extends <PaperCode>JSX.HTMLAttributes&lt;HTMLDivElement&gt;</PaperCode> without <PaperCode>onInput</PaperCode> and <PaperCode>onChange</PaperCode>, which it declares itself.
                Other props land on the wrapping <PaperCode>div</PaperCode>.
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
                        <td><PaperCode>value</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>Required</td>
                        <td>The color, as <PaperCode>#rrggbb</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onInput</PaperCode></td>
                        <td><PaperCode>(value: string) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>Called on every step of a drag, and with every settled color, as <PaperCode>#rrggbb</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onChange</PaperCode></td>
                        <td><PaperCode>(value: string) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>Called once a color is settled: a drag let go, an arrow key, a quick pick, or a hex typed and entered.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>swatches</PaperCode></td>
                        <td><PaperCode>readonly string[]</PaperCode></td>
                        <td>No default</td>
                        <td>Quick picks under the picker, each as <PaperCode>#rrggbb</PaperCode>. The one that matches the color is ringed.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>The square and the hue bar are sliders: arrow keys move them a step, and Shift with an arrow moves them ten.</li>
                <li>The hex field takes <PaperCode>#3e89f7</PaperCode>, <PaperCode>3e89f7</PaperCode> or the short <PaperCode>#38f</PaperCode>, and sets the color on Enter or when it loses focus. Anything else is said wrong under the field and stays as typed until it's fixed.</li>
                <li>The picker keeps the hue it was picked in, so dragging to grey or black and back doesn't lose it.</li>
                <li>Colors are worked out with the helpers in <PaperCode>colorMath</PaperCode>, which PaperUI exports: <PaperCode>hexToHsv</PaperCode>, <PaperCode>hexToOklch</PaperCode>, <PaperCode>contrastRatio</PaperCode> and the others.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="color-math">Color helpers</PaperText>
            <PaperText preset="body" as="p">
                The same math is there for a theme built from a chosen color, such as picking text that reads on it. Each takes and gives <PaperCode>#rrggbb</PaperCode>, and none needs a page, so a service can use them too.
            </PaperText>
            <PaperCode block language="tsx">
{`import { contrastRatio, hexToOklch, oklchToHex } from "@mileniumhq/paperui";

// white or near-black, whichever reads better on the accent
const onAccent = contrastRatio("#ffffff", accent) >= contrastRatio("#0f1319", accent) ? "#ffffff" : "#0f1319";

// the accent a step lighter: OKLCH keeps the hue, and fits the chroma to the screen
const { l, c, h } = hexToOklch(accent);
const lighter = oklchToHex({ l: l + 0.08, c, h });`}
            </PaperCode>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Helper</th>
                        <th>What it gives</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td><PaperCode>isHexColor(value)</PaperCode></td><td>Whether a value is <PaperCode>#rrggbb</PaperCode>.</td></tr>
                    <tr><td><PaperCode>hexToRgb</PaperCode>, <PaperCode>rgbToHex</PaperCode></td><td>A color as its channels, 0 to 255, and back.</td></tr>
                    <tr><td><PaperCode>hexToHsv</PaperCode>, <PaperCode>hsvToHex</PaperCode></td><td>Hue in degrees, saturation and value 0 to 1, as the picker shows them.</td></tr>
                    <tr><td><PaperCode>hexToOklch</PaperCode>, <PaperCode>oklchToHex</PaperCode></td><td>OKLCH, where a lightness step looks the same in every hue. A color past what a screen shows loses chroma until it fits, never hue.</td></tr>
                    <tr><td><PaperCode>relativeLuminance(hex)</PaperCode></td><td>WCAG relative luminance, 0 for black to 1 for white.</td></tr>
                    <tr><td><PaperCode>contrastRatio(a, b)</PaperCode></td><td>WCAG contrast, 1 to 21. Small text needs 4.5, large text and shapes 3.</td></tr>
                    <tr><td><PaperCode>mixHex(a, b, amount)</PaperCode></td><td><PaperCode>a</PaperCode> moved <PaperCode>amount</PaperCode> (0 to 1) of the way to <PaperCode>b</PaperCode>, as <PaperCode>color-mix(in srgb)</PaperCode> does.</td></tr>
                </tbody>
            </PaperTable>
        </PaperFlex>
    );
}
