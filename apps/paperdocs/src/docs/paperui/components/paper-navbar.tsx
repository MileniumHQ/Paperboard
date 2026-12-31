import { getVarCss, PaperButton, PaperCard, PaperCode, PaperFlex, PaperIcon, PaperLink, PaperNavbar, PaperTable, PaperText, PaperTextList } from "@mileniumhq/paperui";

/** The example bar; `narrow` keeps it to a small panel's width, below where its links collapse. */
function Demo(props: { narrow?: boolean }) {
    return (
        <PaperFlex direction="column" fullWidth maxWidth={props.narrow ? getVarCss("size-panel-small") : undefined}>
            <PaperNavbar
                label="Main"
                brand={
                    <>
                        <PaperIcon>deployed_code</PaperIcon>
                        <PaperText preset="heading">Example</PaperText>
                    </>
                }
                links={
                    <>
                        <PaperButton variant="text" size="small" href="/docs/paperui/paperbutton/">Product</PaperButton>
                        <PaperButton variant="text" size="small" href="/docs/paperui/paperlink/">Pricing</PaperButton>
                        <PaperButton variant="text" size="small" href="/docs/paperui/papercard/">About</PaperButton>
                    </>
                }
                actions={<PaperButton size="small">Sign up</PaperButton>}
            />
        </PaperFlex>
    );
}

export default function PaperNavbarDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperNavbar</PaperText>
            <PaperText preset="body" as="p">
                PaperNavbar is a website's top bar: its brand, the links to its pages, and a few actions such as Sign in.
                On a narrow bar the links go behind a menu button and open below it.
                For the bar over a panel's opened page or dialog, use <PaperLink href="/docs/paperui/paperpagebar/">PaperPageBar</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                Pass each part as a slot. Links are usually text <PaperLink href="/docs/paperui/paperbutton/">PaperButtons</PaperLink> with an <PaperCode>href</PaperCode>.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <Demo />
            </PaperCard>
            <PaperCode block language="tsx">
{`import { PaperButton, PaperIcon, PaperNavbar, PaperText } from "@mileniumhq/paperui";

export function SiteBar(props: { onSignUp: () => void }) {
    return (
        <PaperNavbar
            label="Main"
            brand={
                <>
                    <PaperIcon>deployed_code</PaperIcon>
                    <PaperText preset="heading">Example</PaperText>
                </>
            }
            links={
                <>
                    <PaperButton variant="text" size="small" href="/product">Product</PaperButton>
                    <PaperButton variant="text" size="small" href="/pricing">Pricing</PaperButton>
                    <PaperButton variant="text" size="small" href="/about">About</PaperButton>
                </>
            }
            actions={<PaperButton size="small" onClick={props.onSignUp}>Sign up</PaperButton>}
        />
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
                        <td><PaperCode>brand</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>The site's logo and name at the bar's start, usually a link home.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>links</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>The site's pages, in a row after the brand. On a narrow bar they open from the menu button instead, one to a line.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>actions</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>Buttons at the bar's end. They show at every width, before the menu button.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>menu</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td><PaperCode>links</PaperCode></td>
                        <td>What the menu shows on a narrow bar, when it differs from <PaperCode>links</PaperCode>: grouped links under headings, say.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>collapseBelow</PaperCode></td>
                        <td><PaperCode>number</PaperCode></td>
                        <td><PaperCode>PAPER_PANEL_COMPACT_WIDTH</PaperCode> (520)</td>
                        <td>The bar's own width, in pixels, below which the links go behind the menu button.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>label</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default</td>
                        <td>Names the links' navigation landmark for screen readers.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>class</PaperCode>, <PaperCode>style</PaperCode></td>
                        <td>Solid props</td>
                        <td>No default</td>
                        <td>Added to the bar's <PaperCode>header</PaperCode> element.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>The bar measures its own width, not the window's, so it collapses inside a narrow column or a phone-width preview too.</li>
                <li>The menu opens below the bar and pushes what follows down. Escape, Back, a press outside the bar, or following a link in the menu closes it. Widening the bar past <PaperCode>collapseBelow</PaperCode> closes it too.</li>
                <li>The menu button is named Open menu or Close menu, and carries <PaperCode>aria-expanded</PaperCode>.</li>
                <li>The bar has no background or border of its own: it takes its container's.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="examples">Examples</PaperText>
            <PaperText preset="subheader" as="h3" id="narrow">On a narrow bar</PaperText>
            <PaperText preset="body" as="p">
                The same bar in a narrow column: press the menu button to see the links.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <Demo narrow />
            </PaperCard>
        </PaperFlex>
    );
}
