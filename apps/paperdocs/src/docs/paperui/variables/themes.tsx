import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

const knobs: Array<{ variable: string; follows: string }> = [
    { variable: "--paper-primary and the other roles", follows: "Each role's deep shade, the brand color, the focus ring, and the selection." },
    { variable: "--paper-on-primary", follows: "Text and icons on the action color: filled buttons, a checked box. on-color unless set; set it dark for a light action color." },
    { variable: "--paper-surface-*, --paper-text-*, --paper-border-*", follows: "Nothing: set them per mode, as the stock light and dark themes do." },
    { variable: "--paper-uigap", follows: "Every spacing step, the inset, and the effect depth." },
    { variable: "--paper-border-radius", follows: "Cards, modals, menus, the half radius, and the control radius." },
    { variable: "--paper-control-radius", follows: "Buttons, fields, and select menus. Set 999px for pill controls." },
    { variable: "--paper-border-width", follows: "Every border, and the inset seen from outside a card." },
    { variable: "--paper-font-family", follows: "Body text, and the display font unless it is set too." },
    { variable: "--paper-font-family-rounded", follows: "Buttons and fields." },
    { variable: "--paper-font-family-display", follows: "Headlines, headers, subheaders, and titles." },
    { variable: "--paper-tracking-display", follows: "The letter spacing of the display presets." },
    { variable: "--paper-weight-*", follows: "Every weight a component or a weight prop uses, by step." },
    { variable: "--paper-toggle-radius", follows: "PaperToggle's track and knob. Set 999px for a round switch." },
    { variable: "--paper-badge-case, --paper-overline-case", follows: "Whether badges and section overlines are uppercase. Set none to keep them as written." },
    { variable: "--paper-card-shadow", follows: "PaperCard's shadow. None by default." },
    { variable: "--paper-effect-depth", follows: "PaperEffect's shadow. 0px flattens it." },
    { variable: "--paper-deep-amount", follows: "How far each deep shade mixes toward black. 20% by default." },
    { variable: "--paper-ink-toward, --paper-ink-amount", follows: "The ink colors for text on a surface: toward black in light mode and white in dark mode." },
];

export default function ThemesDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Themes</PaperText>
            <PaperText preset="body" as="p">
                A theme is a set of token values. Set a few base tokens and every token built from them follows, so a new gap or color changes the whole interface the same way PaperUI's own theme does.
                Themes are for sites and interfaces built on PaperUI. Panels keep Paperboard's look.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="setting">Setting a theme</PaperText>
            <PaperText preset="body" as="p">
                Pass the values to <PaperLink href="/docs/paperui/paperprovider/">PaperProvider</PaperLink> as <PaperCode>tokens</PaperCode>. They reach its toasts and the menus and dialogs it opens.
            </PaperText>
            <PaperCode block language="tsx">
{`const tokens = {
    primary: "oklch(0.55 0.2 280)",
    uigap: "10px",
    "border-radius": "8px",
    "control-radius": "999px",
    "font-family": "Inter, sans-serif",
    "effect-depth": "0px",
};

<PaperProvider tokens={tokens}>
    <App />
</PaperProvider>`}
            </PaperCode>
            <PaperText preset="body" as="p">
                A stylesheet works too. Derived tokens are worked out on the page root, on every element with <PaperCode>data-paperui-theme</PaperCode>, which includes each provider, and on every element with <PaperCode>data-paperui-tokens</PaperCode>.
                Set base tokens on one of those, so light and dark can differ.
            </PaperText>
            <PaperCode block language="css">
{`[data-paperui-theme="light"] {
    --paper-primary: oklch(0.55 0.2 280);
}

[data-paperui-theme="dark"] {
    --paper-primary: oklch(0.7 0.16 280);
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="tokens">Tokens worth setting</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Variable</th>
                        <th>What follows it</th>
                    </tr>
                </thead>
                <tbody>
                    {knobs.map((k) => (
                        <tr>
                            <td><PaperCode>{k.variable}</PaperCode></td>
                            <td>{k.follows}</td>
                        </tr>
                    ))}
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="derived">Derived tokens</PaperText>
            <PaperTextList>
                <li>A derived token can be set like any other. A theme that sets <PaperCode>--paper-primary-deep</PaperCode> keeps that shade instead of the mix.</li>
                <li>Reading a derived token from script, with <PaperCode>getComputedStyle</PaperCode>, gives a finished value such as <PaperCode>6px</PaperCode>, not the formula.</li>
                <li>Values set inline on an element other than the ones above don't reach its derived tokens. Use a provider, or add <PaperCode>data-paperui-tokens</PaperCode> to the element.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Each token's stock value is on its own page: <PaperLink href="/docs/paperui/colors/">Colors</PaperLink>, <PaperLink href="/docs/paperui/surfaces/">Surfaces and borders</PaperLink>, <PaperLink href="/docs/paperui/typography/">Typography</PaperLink>, and <PaperLink href="/docs/paperui/spacing/">Spacing and layout</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
