import {
    PaperFlex,
    PaperKbd,
    PaperLink,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function BuilderDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Make a page with Builder</PaperText>
            <PaperText preset="body" as="p">
                Drag PaperUI components onto a page to make a site, a dashboard or a panel.
                Add Builder from the Panel Library. Add <PaperLink href="/docs/paperboard/blocks/">Blocks</PaperLink> to make the page interactive.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="layout">Lay out a page</PaperText>
            <PaperText preset="body" as="p">
                In <b>Pages</b> on the left, select <b>New page</b>. Your pages are listed there, and in the <b>Page</b> menu at the top.
                Drag a component from the library on the left onto the page. A line shows where it will land; let go and it appears there. To move a component, drag it. To move a card or a row with everything in it, select it first, then drag from anywhere inside it. On a touch screen, hold it first.
            </PaperText>
            <PaperTextList>
                <li>Drop it above or below another component to stack them.</li>
                <li>Drop it near the left or right side of another component to put them side by side. When only one component is left in a row, Builder removes the row and keeps the component.</li>
                <li>Drop components into a <b>Card</b> to keep them together.</li>
                <li>To call a drag off, press <PaperKbd>Esc</PaperKbd> or let go outside the page.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Click a component to change its settings on the right.
                To select the card or group it sits in, press <PaperKbd>Esc</PaperKbd>.
            </PaperText>
            <PaperText preset="body" as="p">
                On a page or card, set <b>Spacing</b> to <b>Tight</b>, <b>Normal</b> or <b>Roomy</b>, and choose <b>Align</b> and <b>Background</b>.
                Some components have extra options under <b>More settings</b>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="values">Show a value from Blocks</PaperText>
            <PaperTextList ordered>
                <li>In <b>Values</b>, select <b>New value</b>. Give it a name, choose <b>Text</b>, <b>Number</b> or <b>List</b> and select <b>Create</b>.</li>
                <li>In a component's text, type <PaperKbd>{"{"}</PaperKbd> and pick the value where you want it to appear.</li>
                <li>In Blocks, add <b>Set page value</b> to a flow. Pick the page and the value, then give it the new text, number or list.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                To show a component only when a condition is true, select <b>Add condition</b> under <b>Show when</b>.
                For example, show a badge when the number of players is more than 0.
            </PaperText>
            <PaperText preset="body" as="p">
                To rename or delete a value, open its menu in <b>Values</b>. Renaming it updates everywhere the page shows it.
                You can delete a value only after you remove it from the page, and what Blocks set it to is deleted with it.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="buttons">Start a flow with a button</PaperText>
            <PaperText preset="body" as="p">
                Drag a <b>Button</b> onto the page. Under <b>When pressed</b>, give the event a name.
                In Blocks, start a flow with <b>When … button … is pressed</b> and pick the page and the event name.
                Visitors can press the buttons you add, but they can't run blocks themselves.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="preview">Preview the page</PaperText>
            <PaperText preset="body" as="p">
                Select <b>Preview</b> to see the page as a visitor sees it.
                Try <b>Desktop</b>, <b>Tablet</b> and <b>Phone</b>. On narrow screens, components in a row stack automatically.
                Pressing a button in <b>Preview</b> sends its event to Blocks.
            </PaperText>

            <PaperText preset="body" as="p">
                Next: <PaperLink href="/docs/paperboard/browser/">use Paperboard in a browser</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
