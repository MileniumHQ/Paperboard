import {
    PaperCard,
    PaperCode,
    PaperEmptyState,
    PaperFlex,
    PaperLink,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PaperDesktopOnlyDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperDesktopOnly</PaperText>
            <PaperText preset="body" as="p">
                PaperDesktopOnly wraps a panel that needs a computer's screen, such as an editor. On a phone it says the panel
                isn't there yet instead of drawing what can't be used. Blocks and Builder use it.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                Put it around the whole panel. The title says it isn't on phones, and the description says where to go instead and what keeps working.
                On a phone it shows this:
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperEmptyState icon="phonelink_off" title="Notes isn't on phones yet" description="Open Notes on a computer to write and edit notes." />
            </PaperCard>
            <PaperCode block language="tsx">
{`import { PaperDesktopOnly } from "@mileniumhq/paperui";

export default function App() {
    return (
        <PaperDesktopOnly title={t("phone.title")} description={t("phone.description")}>
            <Editor />
        </PaperDesktopOnly>
    );
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="api">API</PaperText>
            <PaperCode block language="tsx">
{`interface PaperDesktopOnlyProps {
    /** that it isn't on phones: "Blocks isn't on phones yet" */
    title: string;
    /** where to go instead, and what keeps working meanwhile */
    description: string;
    /** the panel, drawn only at a computer's width */
    children: JSX.Element;
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>A phone is a window narrower than <PaperCode>PAPER_PANEL_COMPACT_WIDTH</PaperCode>, the same width <PaperLink href="/docs/paperui/paperpanel/#create-paper-compact">createPaperCompact</PaperLink> reads.</li>
                <li>The panel is closed while the window is narrow and opened again when it widens, so it starts fresh.</li>
                <li>Anything the panel runs in its service keeps running. Say so in the description when people would worry.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
