import { createSignal } from "solid-js";
import {
    PaperCard,
    PaperCode,
    PaperFlex,
    PaperKbd,
    PaperLink,
    PaperList,
    PaperListAction,
    PaperListItem,
    PaperListLabel,
    PaperListSection,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PaperListDoc() {
    const [selected, setSelected] = createSignal("overview");
    const [page, setPage] = createSignal<string | number>("overview");

    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperList</PaperText>
            <PaperText preset="body" as="p">
                PaperList is a selectable list of rows, vertical like a sidebar or horizontal like a tab strip.
                Use it when the user picks an item to open, switches between tabs, or reorders and closes entries.
                It comes in two looks: separated rows for lists of things, and a menu of rounded entries for navigation, such as a panel's sidebar or a site's sections.
                Use <PaperLink href="/docs/paperui/paperkeyvaluelist/">PaperKeyValueList</PaperLink> for read-only label and value rows.
                With <PaperCode>selectable={"{false}"}</PaperCode> it only shows rows, such as what is updating, with a loader on each.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                Give the list a <PaperCode>name</PaperCode>, bind <PaperCode>value</PaperCode> and <PaperCode>onValueChange</PaperCode>, and add a PaperListItem for each row.
                Each item has a <PaperCode>value</PaperCode> and its text as children.
                Use <PaperLink href="/docs/paperui/paperselector/">PaperSelector</PaperLink> to pick a setting's value inside a page, <PaperLink href="/docs/paperui/paperselectmenu/">PaperSelectMenu</PaperLink> for a dropdown, and <PaperLink href="/docs/paperui/papercontextmenu/">PaperContextMenu</PaperLink> for a floating menu of actions.
            </PaperText>
            <PaperCard data-docs-demo surface="front">
                <PaperList
                    name="docs-list"
                    value={selected()}
                    onValueChange={(value) => setSelected(String(value))}
                    fullWidth
                    borderless
                >
                    <PaperListItem value="overview" icon="dashboard" description="Description">Overview</PaperListItem>
                    <PaperListItem value="players" icon="group">Players</PaperListItem>
                    <PaperListItem value="logs" icon="description">Logs</PaperListItem>
                    <PaperListItem value="locked" icon="lock" disabled>Disabled</PaperListItem>
                </PaperList>
            </PaperCard>
            <PaperCode block language="tsx">
{`import { createSignal } from "solid-js";
import { PaperCard, PaperList, PaperListItem } from "@mileniumhq/paperui";

export function Example() {
    const [selected, setSelected] = createSignal("overview");

    return (
        <PaperCard surface="front">
            <PaperList
                name="docs-list"
                value={selected()}
                onValueChange={(value) => setSelected(String(value))}
                fullWidth
                borderless
            >
                <PaperListItem value="overview" icon="dashboard" description="Description">Overview</PaperListItem>
                <PaperListItem value="players" icon="group">Players</PaperListItem>
                <PaperListItem value="logs" icon="description">Logs</PaperListItem>
                <PaperListItem value="locked" icon="lock" disabled>Disabled</PaperListItem>
            </PaperList>
        </PaperCard>
    );
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="props">Props</PaperText>
            <PaperText preset="subheader" as="h3" id="list-props">PaperList</PaperText>
            <PaperText preset="body" as="p">
                PaperListProps is the selection props plus <PaperCode>JSX.HTMLAttributes&lt;HTMLDivElement&gt;</PaperCode>.
                Other props land on the root <PaperCode>div</PaperCode>.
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
                        <td><PaperCode>name</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>Required, no default</td>
                        <td>Names the group of native inputs inside the items. Use a name that is unique on the page: two lists with one name share a radio group.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>value</PaperCode></td>
                        <td><PaperCode>string | number</PaperCode></td>
                        <td>No default (uncontrolled)</td>
                        <td>The selected item's <PaperCode>value</PaperCode>. When set, you own the selection. Pass <PaperCode>""</PaperCode> for a controlled list with nothing selected.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>defaultValue</PaperCode></td>
                        <td><PaperCode>string | number</PaperCode></td>
                        <td>No default (nothing selected)</td>
                        <td>Initial selection of an uncontrolled list.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onValueChange</PaperCode></td>
                        <td><PaperCode>(v: string | number) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>Called with the chosen item's value, with its original type. Not used when <PaperCode>multiple</PaperCode> is set.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>multiple</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (single)</td>
                        <td>Lets any number of items be selected; choosing a selected item unselects it. The items hold checkboxes instead of radios.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>values</PaperCode>, <PaperCode>defaultValues</PaperCode></td>
                        <td><PaperCode>readonly (string | number)[]</PaperCode></td>
                        <td>No default (empty)</td>
                        <td>The selection in multiple mode, controlled and uncontrolled.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onValuesChange</PaperCode></td>
                        <td><PaperCode>(v: (string | number)[]) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>Called with the new selection in multiple mode.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>direction</PaperCode></td>
                        <td><PaperCode>"horizontal" | "vertical"</PaperCode></td>
                        <td><PaperCode>"vertical"</PaperCode></td>
                        <td><PaperCode>"horizontal"</PaperCode> lays the items in a row, as a tab strip.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>horizontal</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Shorthand for <PaperCode>direction="horizontal"</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>variant</PaperCode></td>
                        <td><PaperCode>"separated" | "menu"</PaperCode></td>
                        <td><PaperCode>"separated"</PaperCode></td>
                        <td><PaperCode>"separated"</PaperCode>: square rows split by lines. For lists of things: servers, files, players. <PaperCode>"menu"</PaperCode>: rounded entries with no lines. For navigation. A horizontal menu has a line under it and no scrollbar. See Menus.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>reorderable</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>Lets the user drag items into a new order. See Reordering.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onReorder</PaperCode></td>
                        <td><PaperCode>(ids: (string | number)[]) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>Called with the new order of item values after a drop. The values are strings.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onBeforeItemClose</PaperCode></td>
                        <td>Close handler</td>
                        <td>No default</td>
                        <td>List-wide version of the item's <PaperCode>onBeforeClose</PaperCode>. Setting it, <PaperCode>onItemClose</PaperCode>, or <PaperCode>onItemClosed</PaperCode> gives every item a close button. See Closing items.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onItemClose</PaperCode></td>
                        <td>Close handler</td>
                        <td>No default</td>
                        <td>List-wide version of the item's <PaperCode>onClose</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onItemClosed</PaperCode></td>
                        <td><PaperCode>(v: string | number) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>List-wide version of the item's <PaperCode>onClosed</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>borderless</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (right border)</td>
                        <td>Removes the list's right border.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>standalone</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>The list is its own card: full width, as tall as its rows, with a border on every side, rounded corners, and its labels and rows clipped to them. Its labels sit on the card surface, not the inset well of a sidebar list. Use it for a list that shares its container with other content.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>embedded</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>For a list inside a host that already frames it, such as your own sidebar or a card: no border, no surface, no scrolling of its own, the host's width, and only as tall as its rows, so it can sit under a search field or beside another list. It also keeps the list from being a panel's navigation.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>fullWidth</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default</td>
                        <td>Fills the container's width. Without it a vertical list is <PaperCode>--paper-size-sidebar</PaperCode> (190 pixels) wide.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>fullHeight</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default</td>
                        <td><PaperCode>true</PaperCode> forces full height. A vertical list is full height already; a horizontal one is auto height.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>flex</PaperCode></td>
                        <td><PaperCode>boolean | number | CSS flex</PaperCode></td>
                        <td>No default</td>
                        <td><PaperCode>true</PaperCode> is <PaperCode>1 1 0%</PaperCode>, <PaperCode>false</PaperCode> is <PaperCode>none</PaperCode>, a number is <PaperCode>n n 0%</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>scrollable</PaperCode></td>
                        <td><PaperCode>boolean | "x" | "y"</PaperCode></td>
                        <td><PaperCode>true</PaperCode>, <PaperCode>false</PaperCode> when embedded</td>
                        <td>The list scrolls on its layout axis instead of squeezing its rows. <PaperCode>"x"</PaperCode> or <PaperCode>"y"</PaperCode> forces an axis. <PaperCode>false</PaperCode> turns scrolling off and lets rows shrink.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>background</PaperCode></td>
                        <td><PaperCode>PaperBackgroundSurface</PaperCode></td>
                        <td>No default</td>
                        <td>The list's surface: a background surface name or <PaperCode>"transparent"</PaperCode>. Without it the list uses <PaperCode>surface-inset</PaperCode>. Use <PaperCode>"surface-raised"</PaperCode> or <PaperCode>"transparent"</PaperCode> inside a card that already has a surface.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>selectable</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>true</PaperCode></td>
                        <td><PaperCode>false</PaperCode>: the list only shows rows. Items can't be chosen, so they render no input, don't highlight on hover and are never marked as selected. <PaperCode>name</PaperCode> is then optional. Items' <PaperCode>actions</PaperCode> still work.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>buttons</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>A list of buttons, like a phone's navigation list. Pressing an item still chooses it (<PaperCode>onValueChange</PaperCode>, the item's <PaperCode>onClick</PaperCode>), but no item keeps the highlight, because what it opens covers the list. Pass it only in that layout; a sidebar beside its content keeps showing what's open.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>compact</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>Smaller rows for a dense sidebar, such as vertical tabs. Icons are small and padding is tighter.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>class</PaperCode>, <PaperCode>classList</PaperCode>, <PaperCode>style</PaperCode></td>
                        <td>Solid props</td>
                        <td>No default</td>
                        <td>Added to the root. An object <PaperCode>style</PaperCode> is merged last.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h3" id="item-props">PaperListItem</PaperText>
            <PaperText preset="body" as="p">
                PaperListItemProps extends <PaperCode>JSX.HTMLAttributes&lt;HTMLLabelElement&gt;</PaperCode> without <PaperCode>onClose</PaperCode>, which has a different signature here.
                Other props, such as <PaperCode>onContextMenu</PaperCode> for a right-click or long press, land on the visible item.
                An item sits in its PaperList, directly or in a PaperListSection.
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
                        <td><PaperCode>string | number</PaperCode></td>
                        <td>Required, no default</td>
                        <td>The item's identity, passed to <PaperCode>onValueChange</PaperCode> and compared with the list's <PaperCode>value</PaperCode>. Keep it unique in the list.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>children</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>The item's title.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>description</PaperCode></td>
                        <td><PaperCode>JSX.Element | string</PaperCode></td>
                        <td>No default</td>
                        <td>Secondary text under the title.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>icon</PaperCode></td>
                        <td><PaperCode>JSX.Element | string</PaperCode></td>
                        <td>No default</td>
                        <td>A leading icon: a string is a Material icon name, an element such as a <PaperLink href="/docs/paperui/paperavatar/">PaperAvatar</PaperLink> is rendered as is.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>loaderStatus</PaperCode></td>
                        <td><PaperCode>LoaderStatus</PaperCode></td>
                        <td>No default</td>
                        <td>A small <PaperLink href="/docs/paperui/paperloader/">PaperLoader</PaperLink> in the icon's place, for an item that is doing something. It replaces <PaperCode>icon</PaperCode> while set.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>percent</PaperCode></td>
                        <td><PaperCode>number</PaperCode></td>
                        <td><PaperCode>0</PaperCode></td>
                        <td>How far the loader has come, 0 to 100, for <PaperCode>loaderStatus="loading"</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>actions</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>Trailing controls, such as a menu button. A press in them is theirs: it never chooses the item, reaches the item's own handlers or starts a drag, so a control needs no guard of its own. They keep their full width: the title shortens before they do, and every row's actions end at the same distance from the list's edge.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>wrapTitle</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>The title wraps onto more lines instead of ending in an ellipsis, for a title that has to be read whole, such as a question or a path.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>fixed</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Keeps the item where it is in a reorderable list. See Reordering.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>disabled</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Dims the item and keeps it from being selected.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>href</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default</td>
                        <td>Renders the item as a link instead of a choice. See Links.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>level</PaperCode></td>
                        <td><PaperCode>number</PaperCode></td>
                        <td>The enclosing section's depth</td>
                        <td>How many steps the item indents. Sections set it for their items, so you rarely pass it.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onDragOver</PaperCode>, <PaperCode>onDragLeave</PaperCode>, <PaperCode>onDrop</PaperCode></td>
                        <td><PaperCode>(event: DragEvent) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>For an item that takes what is dragged onto it, such as the handlers of <PaperCode>createPaperFileViewDropTarget</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>closeable</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Adds a close button to the item. Setting <PaperCode>onBeforeClose</PaperCode>, <PaperCode>onClose</PaperCode>, or <PaperCode>onClosed</PaperCode> does too.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onBeforeClose</PaperCode></td>
                        <td>Close handler</td>
                        <td>No default</td>
                        <td>Runs first and is awaited. Return <PaperCode>false</PaperCode> or call <PaperCode>event.preventDefault()</PaperCode> to cancel the close.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onClose</PaperCode></td>
                        <td>Close handler</td>
                        <td>No default</td>
                        <td>Runs on every close click, even when a before handler cancelled it.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onClosed</PaperCode></td>
                        <td><PaperCode>(v: string | number) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>Runs only when the close was not cancelled. Remove the item from your data here.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>class</PaperCode>, <PaperCode>classList</PaperCode>, <PaperCode>style</PaperCode></td>
                        <td>Solid props</td>
                        <td>No default</td>
                        <td>Added to the item. An object <PaperCode>style</PaperCode> is merged after the drag offset.</td>
                    </tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                The close handlers have these signatures. The list's <PaperCode>onBeforeItemClose</PaperCode>, <PaperCode>onItemClose</PaperCode>, and <PaperCode>onItemClosed</PaperCode> take the same ones.
            </PaperText>
            <PaperCode block language="ts">
{`onBeforeClose(event: PaperListItemCloseEvent): boolean | Promise<boolean> | void;
onClose(event: PaperListItemCloseEvent): void;
onClosed(value: string | number): void;`}
            </PaperCode>
            <PaperText preset="body" as="p">
                PaperListItemCloseEvent is <PaperCode>{"{ value: string | number; nativeEvent: MouseEvent; preventDefault(): void; defaultPrevented: boolean }"}</PaperCode>.
            </PaperText>

            <PaperText preset="subheader" as="h3" id="label-props">PaperListLabel</PaperText>
            <PaperText preset="body" as="p">
                PaperListLabel is a small subtle heading between items that names the group below it.
                It takes PaperText props and children, and is not selectable.
            </PaperText>

            <PaperText preset="subheader" as="h3" id="section-props">PaperListSection</PaperText>
            <PaperText preset="body" as="p">
                PaperListSection groups items under a header that can fold them away. Items inside it indent one step per nesting.
                Its props extend <PaperCode>JSX.HTMLAttributes&lt;HTMLDivElement&gt;</PaperCode> without <PaperCode>title</PaperCode>.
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
                        <td><PaperCode>title</PaperCode></td>
                        <td><PaperCode>string | JSX.Element</PaperCode></td>
                        <td>Required, no default</td>
                        <td>The header. A string is drawn as bold small text.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>icon</PaperCode></td>
                        <td><PaperCode>JSX.Element | string</PaperCode></td>
                        <td>No default</td>
                        <td>A string is a Material icon name.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>collapsible</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>true</PaperCode></td>
                        <td>Shows a chevron and lets a click, <PaperKbd>Enter</PaperKbd> or <PaperKbd>Space</PaperKbd> on the header fold the section. <PaperCode>false</PaperCode> makes a plain header that is always open.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>defaultOpen</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>true</PaperCode></td>
                        <td>Whether the section starts open.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>open</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default</td>
                        <td>Controls whether the section is open: a press on the header only asks, through <PaperCode>onOpenChange</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onOpenChange</PaperCode></td>
                        <td><PaperCode>(open: boolean) =&gt; void</PaperCode></td>
                        <td>No default</td>
                        <td>Called with the state a press on the header asks for, controlled or not.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h3" id="action-props">PaperListAction</PaperText>
            <PaperText preset="body" as="p">
                PaperListAction is an item that does something, such as opening a dialog to add an item, instead of being chosen.
                It takes a button's props, plus <PaperCode>icon</PaperCode> and <PaperCode>level</PaperCode> as on PaperListItem. The label is the children.
                It is never the list's value, is never drawn selected, and never opens a page in a phone-width panel.
            </PaperText>
            <PaperCode block language="tsx">
{`<PaperListLabel>Folders</PaperListLabel>
<For each={folders()}>{(f) => <PaperListItem value={f.id} icon="folder">{f.name}</PaperListItem>}</For>
<PaperListAction icon="add" onClick={() => setLinking(true)}>Link a folder</PaperListAction>`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperText preset="subheader" as="h3" id="selection">Selection</PaperText>
            <PaperTextList>
                <li>Each item is a <PaperCode>label</PaperCode> around a visually hidden native radio input (a checkbox with <PaperCode>multiple</PaperCode>) that shares the list's <PaperCode>name</PaperCode>. Selection, focus, and form semantics are the browser's.</li>
                <li>A controlled list changes only when you change <PaperCode>value</PaperCode>. <PaperCode>onValueChange</PaperCode> reports the request, and a refused one leaves the inputs on the selected item.</li>
                <li>With <PaperCode>buttons</PaperCode>, each item holds a native button instead of a radio input, and pressing the selected item calls <PaperCode>onValueChange</PaperCode> again with its value. The arrow keys move focus between the items without choosing, past disabled ones and around the ends. <PaperKbd>Enter</PaperKbd> or <PaperKbd>Space</PaperKbd> chooses the focused item.</li>
                <li>The selected item is filled with a tint of the primary color.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="links">Links</PaperText>
            <PaperTextList>
                <li>With <PaperCode>href</PaperCode> an item is an <PaperCode>a</PaperCode> that looks like any other. It has no input, and following it never calls <PaperCode>onValueChange</PaperCode>: the browser or your router navigates.</li>
                <li>The list's <PaperCode>value</PaperCode> still marks the matching item, and gives it <PaperCode>aria-current="page"</PaperCode>. Derive <PaperCode>value</PaperCode> from the current location.</li>
                <li>A disabled link loses its <PaperCode>href</PaperCode> and gets <PaperCode>aria-disabled="true"</PaperCode>.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="sections">Sections</PaperText>
            <PaperTextList>
                <li>A closed section does not render its items, so they are not in the page, not focusable, and not found by text search.</li>
                <li>Sections nest. Each level indents its items, labels and headers a step further.</li>
                <li>Reordering takes only items that are direct children of the list.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="in-a-panel">In a PaperPanel</PaperText>
            <PaperTextList>
                <li>A vertical list beside a <PaperLink href="/docs/paperui/paperpanel/">PaperPanel</PaperLink>'s <PaperLink href="/docs/paperui/paperinterfacegroup/">PaperInterfaceGroup</PaperLink> is the panel's navigation. Give it <PaperCode>variant="menu"</PaperCode>, and have the group's <PaperCode>value</PaperCode> follow the list's.</li>
                <li>In the panel's phone layout the list fills the panel and is a list of buttons: choosing an item, even the current one, opens its page, and the page bar shows the item's title and icon. No item stays selected, because the page covers the list. While a page is open the list is inert.</li>
                <li>A horizontal list, an <PaperCode>embedded</PaperCode> one, one inside the interface group, and one in a dialog or popover are not the panel's navigation.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="reordering">Reordering</PaperText>
            <PaperTextList>
                <li>With <PaperCode>reorderable</PaperCode>, press an item with the primary button and drag it along the list's axis. A drag starts after 6 pixels of movement; shorter movement is a click. With a finger, hold an item of a vertical list for half a second before you drag it, because a shorter press scrolls.</li>
                <li>An item with <PaperCode>fixed</PaperCode> stays where it is and is not in the order. Keep the others together, because the drag passes only them.</li>
                <li>Items shift out of the way while you drag. On drop, <PaperCode>onReorder</PaperCode> gets the full new order. The list does not reorder its own children: reorder your data, and the items follow.</li>
                <li>The order is read from the DOM, so the values passed to <PaperCode>onReorder</PaperCode> are strings, even if the items' values are numbers. Convert them back when you look items up.</li>
                <li>Only items that are direct children take part. A drop that lands where the drag began does not call <PaperCode>onReorder</PaperCode>. The click that ends a drag is swallowed, so it does not select the item.</li>
                <li>Escape during a drag calls it off: the items go back where they were, <PaperCode>onReorder</PaperCode> is not called, and letting go selects nothing. The Escape does not reach a dialog around the list.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="closing">Closing items</PaperText>
            <PaperTextList>
                <li>The close button is a tiny icon button named <PaperCode>Close</PaperCode>. It does not remove anything: you remove the item from your data.</li>
                <li>Order of events for a click: the item's <PaperCode>onBeforeClose</PaperCode>, then the list's <PaperCode>onBeforeItemClose</PaperCode> (skipped if the item already cancelled), then the item's <PaperCode>onClose</PaperCode> and the list's <PaperCode>onItemClose</PaperCode>, then, if not cancelled, the item's <PaperCode>onClosed</PaperCode> and the list's <PaperCode>onItemClosed</PaperCode>.</li>
                <li>Use the before handler to confirm unsaved work: return <PaperCode>false</PaperCode> after the user declines.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="layout">Layout</PaperText>
            <PaperTextList>
                <li>Left alone, a vertical list is a sidebar: 190 pixels wide, full height, a right border, on the inset surface.</li>
                <li>A list that is all its container holds (a card, a dialog's pane) fills it: the container has no padding, and the list is <PaperCode>fullWidth</PaperCode> and <PaperCode>borderless</PaperCode>, so the container's edge frames it. When the container has a surface of its own, the list is <PaperCode>background="transparent"</PaperCode> too, so the room under a short list is the container's, not a band of the list's inset surface.</li>
                <li>A list that shares its container with other content, such as a title, a description, or a form, is <PaperCode>standalone</PaperCode>. Never leave a borderless list in a padded box beside other content: its rows have square corners and its labels have no side borders.</li>
                <li>A horizontal list is full width and auto height, with no right border.</li>
                <li>A menu has padding around its entries and a quarter gap between them, so its rounded entries don't touch the edge or each other.</li>
                <li>A list scrolls rather than crushing its rows when it overflows.</li>
                <li>A title stays on one line: one that doesn't fit, such as a long plugin or player name with no spaces, ends in an ellipsis before it reaches the item's actions. The description wraps instead. With <PaperCode>wrapTitle</PaperCode> the title wraps too.</li>
                <li>Items keep the same padding whatever their actions hold, so a switch in a row of buttons lines up with a switch alone in another row. Only a closeable item's close button sits closer to its edge.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="examples">Examples</PaperText>
            <PaperText preset="subheader" as="h3" id="menus">Menus</PaperText>
            <PaperText preset="body" as="p">
                A menu is the list for navigation. The demo uses <PaperCode>embedded</PaperCode> because the card already frames it.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperList variant="menu" name="docs-menu" embedded value={page()} onValueChange={setPage}>
                    <PaperListItem value="overview" icon="home">Overview</PaperListItem>
                    <PaperListItem value="settings" icon="settings" description="Options for this panel">Settings</PaperListItem>
                    <PaperListLabel>Library</PaperListLabel>
                    <PaperListItem value="photos" icon="photo">Photos</PaperListItem>
                    <PaperListAction icon="add">Add a folder</PaperListAction>
                </PaperList>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperList variant="menu" name="docs-menu" embedded value={page()} onValueChange={setPage}>
    <PaperListItem value="overview" icon="home">Overview</PaperListItem>
    <PaperListItem value="settings" icon="settings" description="Options for this panel">Settings</PaperListItem>
    <PaperListLabel>Library</PaperListLabel>
    <PaperListItem value="photos" icon="photo">Photos</PaperListItem>
    <PaperListAction icon="add" onClick={addFolder}>Add a folder</PaperListAction>
</PaperList>`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="panel-navigation">A panel's navigation</PaperText>
            <PaperText preset="body" as="p">
                The Game Server panel opens with a back item, then a label with the server's name, then its tabs.
            </PaperText>
            <PaperCode block language="tsx">
{`import { createSignal } from "solid-js";
import {
    PaperInterfaceGroup,
    PaperInterfaceItem,
    PaperList,
    PaperListItem,
    PaperListLabel,
    PaperPanel,
    PaperText,
} from "@mileniumhq/paperui";

export function App(props: { onHome: () => void }) {
    const [tab, setTab] = createSignal<string | number>("console");

    return (
        <PaperPanel>
            <PaperList
                variant="menu"
                name="main-menu"
                value={tab()}
                onValueChange={(value) => {
                    if (value === "home") props.onHome();
                    else setTab(value);
                }}
            >
                <PaperListItem value="home" icon="arrow_back">All items</PaperListItem>
                <PaperListLabel>Item name</PaperListLabel>
                <PaperListItem value="console" icon="terminal">Console</PaperListItem>
                <PaperListItem value="files" icon="folder">Files</PaperListItem>
            </PaperList>
            <PaperInterfaceGroup value={tab()}>
                <PaperInterfaceItem value="console">
                    <PaperText preset="body" as="p">Console</PaperText>
                </PaperInterfaceItem>
                <PaperInterfaceItem value="files">
                    <PaperText preset="body" as="p">Files</PaperText>
                </PaperInterfaceItem>
            </PaperInterfaceGroup>
        </PaperPanel>
    );
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="folding-sections">Folding sections</PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperList variant="menu" name="docs-sections" embedded defaultValue="one">
                    <PaperListSection title="Open section" icon="folder_open">
                        <PaperListItem value="one">One</PaperListItem>
                        <PaperListItem value="two">Two</PaperListItem>
                    </PaperListSection>
                    <PaperListSection title="Closed section" icon="folder" defaultOpen={false}>
                        <PaperListItem value="three">Three</PaperListItem>
                    </PaperListSection>
                </PaperList>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperList variant="menu" name="docs-sections" embedded defaultValue="one">
    <PaperListSection title="Open section" icon="folder_open">
        <PaperListItem value="one">One</PaperListItem>
        <PaperListItem value="two">Two</PaperListItem>
    </PaperListSection>
    <PaperListSection title="Closed section" icon="folder" defaultOpen={false}>
        <PaperListItem value="three">Three</PaperListItem>
    </PaperListSection>
</PaperList>`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="menu-tabs">A menu's tab strip</PaperText>
            <PaperText preset="body" as="p">
                A horizontal menu is a row of entries with a line under it. When they are wider than the row, it scrolls sideways with no visible scrollbar.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperList variant="menu" name="docs-tabs" horizontal embedded defaultValue="a">
                    <PaperListItem value="a">First</PaperListItem>
                    <PaperListItem value="b">Second</PaperListItem>
                    <PaperListItem value="c">Third</PaperListItem>
                </PaperList>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperList variant="menu" name="docs-tabs" horizontal embedded defaultValue="a">
    <PaperListItem value="a">First</PaperListItem>
    <PaperListItem value="b">Second</PaperListItem>
    <PaperListItem value="c">Third</PaperListItem>
</PaperList>`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="route-links">Items that are links</PaperText>
            <PaperText preset="body" as="p">
                Pass <PaperCode>href</PaperCode> and set the list's <PaperCode>value</PaperCode> from the route. The docs sidebar you are reading is built this way.
            </PaperText>
            <PaperCode block language="tsx">
{`export function Nav(props: { path: string }) {
    return (
        <PaperList variant="menu" name="site-nav" aria-label="Site" value={props.path}>
            <PaperListItem value="/" href="/" icon="home">Home</PaperListItem>
            <PaperListItem value="/docs/" href="/docs/" icon="menu_book">Docs</PaperListItem>
        </PaperList>
    );
}`}
            </PaperCode>


            <PaperText preset="subheader" as="h3" id="grouped">Groups with labels</PaperText>
            <PaperCard data-docs-demo surface="front">
                <PaperList name="docs-grouped" defaultValue="a" fullWidth borderless>
                    <PaperListLabel>Group</PaperListLabel>
                    <PaperListItem value="a">First</PaperListItem>
                    <PaperListItem value="b">Second</PaperListItem>
                    <PaperListLabel>Another group</PaperListLabel>
                    <PaperListItem value="c">Third</PaperListItem>
                </PaperList>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperList name="docs-grouped" defaultValue="a" fullWidth borderless>
    <PaperListLabel>Group</PaperListLabel>
    <PaperListItem value="a">First</PaperListItem>
    <PaperListItem value="b">Second</PaperListItem>
    <PaperListLabel>Another group</PaperListLabel>
    <PaperListItem value="c">Third</PaperListItem>
</PaperList>`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="standalone">Beside other content</PaperText>
            <PaperText preset="body" as="p">
                A list under a title, in a card with padding, is its own card with <PaperCode>standalone</PaperCode>: its border runs around the labels as well as the rows.
            </PaperText>
            <PaperCard data-docs-demo surface="front" padding="full">
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="heading">Channels</PaperText>
                    <PaperList selectable={false} standalone>
                        <PaperListLabel>Info</PaperListLabel>
                        <PaperListItem value="rules" icon="tag" description="Text">rules</PaperListItem>
                        <PaperListItem value="announcements" icon="campaign" description="Announcement">announcements</PaperListItem>
                    </PaperList>
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperCard padding="full">
    <PaperFlex direction="column" gap="half">
        <PaperText preset="heading">Channels</PaperText>
        <PaperList selectable={false} standalone>
            <PaperListLabel>Info</PaperListLabel>
            <PaperListItem value="rules" icon="tag" description="Text">rules</PaperListItem>
            <PaperListItem value="announcements" icon="campaign" description="Announcement">announcements</PaperListItem>
        </PaperList>
    </PaperFlex>
</PaperCard>`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="static">A list that only shows things</PaperText>
            <PaperText preset="body" as="p">
                Paperboard's update list is a list that can't be selected, with a loader on each row and a button on the row that needs one.
            </PaperText>
            <PaperCard data-docs-demo surface="front">
                <PaperList selectable={false} fullWidth borderless scrollable={false}>
                    <PaperListItem value="gameserver" loaderStatus="loading" percent={40} description="Downloading 4.0 MB of 10.0 MB">Game Server</PaperListItem>
                    <PaperListItem value="java" loaderStatus="waiting" description="Waiting">Java 21</PaperListItem>
                    <PaperListItem value="paperboard" loaderStatus="success" description="Updated to 1.4.0">Paperboard</PaperListItem>
                </PaperList>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperList selectable={false} fullWidth borderless scrollable={false}>
    <PaperListItem value="gameserver" loaderStatus="loading" percent={40} description="Downloading 4.0 MB of 10.0 MB">
        Game Server
    </PaperListItem>
    <PaperListItem value="java" loaderStatus="waiting" description="Waiting">Java 21</PaperListItem>
    <PaperListItem value="paperboard" loaderStatus="success" description="Updated to 1.4.0">Paperboard</PaperListItem>
</PaperList>`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="tabs">Closeable, reorderable tabs</PaperText>
            <PaperText preset="body" as="p">
                The terminal panel's tab strip is a horizontal list with <PaperCode>reorderable</PaperCode>, a close button on each tab, and the tab id as the value.
                It applies the new order to its own data and tells the user when saving the order failed.
            </PaperText>
            <PaperCode block language="tsx">
{`import { createSignal, For } from "solid-js";
import { PaperList, PaperListItem } from "@mileniumhq/paperui";

interface Tab {
    id: string;
    label: string;
}

export function Tabs(props: { initial: Tab[] }) {
    const [tabs, setTabs] = createSignal(props.initial);
    const [active, setActive] = createSignal(props.initial[0]?.id ?? "");

    return (
        <PaperList
            name="tabs"
            direction="horizontal"
            value={active()}
            onValueChange={(value) => setActive(String(value))}
            reorderable
            onReorder={(order) =>
                setTabs((current) =>
                    order.map((id) => current.find((tab) => tab.id === id)!).filter(Boolean),
                )
            }
        >
            <For each={tabs()}>
                {(tab) => (
                    <PaperListItem
                        value={tab.id}
                        icon="terminal"
                        onClosed={(id) => setTabs((current) => current.filter((item) => item.id !== id))}
                    >
                        {tab.label}
                    </PaperListItem>
                )}
            </For>
        </PaperList>
    );
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="compact">Compact vertical tabs</PaperText>
            <PaperText preset="body" as="p">
                The terminal panel's vertical tabs are a <PaperCode>compact</PaperCode> list: many tabs fit down a narrow sidebar, and a long name ends in an ellipsis.
            </PaperText>
            <PaperCard data-docs-demo surface="front">
                <PaperList name="docs-compact" defaultValue="build" compact reorderable fullWidth borderless scrollable={false}>
                    <PaperListItem value="build" icon="terminal" closeable>zsh</PaperListItem>
                    <PaperListItem value="server" icon="terminal" closeable>Server — java</PaperListItem>
                    <PaperListItem value="logs" icon="terminal" closeable>tail -f /var/log/paperboard/daemon.log</PaperListItem>
                </PaperList>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperList name="tabs" value={active()} onValueChange={(v) => setActive(String(v))} compact reorderable>
    <For each={tabs()}>
        {(tab) => (
            <PaperListItem value={tab.id} icon="terminal" onClosed={closeTab}>
                {tab.label}
            </PaperListItem>
        )}
    </For>
</PaperList>`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="confirm-close">Confirm before closing</PaperText>
            <PaperCode block language="tsx">
{`import { createSignal, For } from "solid-js";
import { PaperButton, PaperList, PaperListItem, PaperModal, PaperText } from "@mileniumhq/paperui";

export function Drafts() {
    const [tabs, setTabs] = createSignal([{ id: "draft", label: "Draft", unsaved: true }]);
    const [asking, setAsking] = createSignal<string | null>(null);
    const remove = (id: string) => setTabs((current) => current.filter((tab) => tab.id !== id));

    return (
        <>
            <PaperList name="drafts" value="draft">
                <For each={tabs()}>
                    {(tab) => (
                        <PaperListItem
                            value={tab.id}
                            closeable
                            onBeforeClose={() => {
                                if (!tab.unsaved) return true;
                                setAsking(tab.id);
                                return false;
                            }}
                            onClosed={(id) => remove(String(id))}
                        >
                            {tab.label}
                        </PaperListItem>
                    )}
                </For>
            </PaperList>
            <PaperModal
                open={asking() !== null}
                onClose={() => setAsking(null)}
                title="Discard changes"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setAsking(null)}>Keep editing</PaperButton>
                        <PaperButton
                            variant="danger"
                            onClick={() => {
                                remove(asking()!);
                                setAsking(null);
                            }}
                        >
                            Discard
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body" as="p">The draft has unsaved changes.</PaperText>
            </PaperModal>
        </>
    );
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="multiple">Several selected</PaperText>
            <PaperCode block language="tsx">
{`import { createSignal } from "solid-js";
import { PaperList, PaperListItem } from "@mileniumhq/paperui";

export function Filters() {
    const [chosen, setChosen] = createSignal<(string | number)[]>(["a"]);

    return (
        <PaperList name="filters" multiple values={chosen()} onValuesChange={setChosen} fullWidth borderless>
            <PaperListItem value="a">First</PaperListItem>
            <PaperListItem value="b">Second</PaperListItem>
        </PaperList>
    );
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h3" id="choosing">Choosing a neighbor</PaperText>
            <PaperText preset="body" as="p">
                Use <PaperLink href="/docs/paperui/paperselector/">PaperSelector</PaperLink> for a compact set of choices, a menu (<PaperCode>variant="menu"</PaperCode>) for a panel's navigation, and <PaperLink href="/docs/paperui/paperchip/">PaperChip</PaperLink> for independent filter toggles.
            </PaperText>
        </PaperFlex>
    );
}
