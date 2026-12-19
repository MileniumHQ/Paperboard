import {
    PaperButton,
    PaperCard,
    PaperCode,
    PaperContextMenuItem,
    PaperEditorBar,
    PaperEffect,
    PaperFlex,
    PaperIcon,
    PaperLink,
    PaperMenuBarMenu,
    PaperSeparator,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";
import { createSignal } from "solid-js";

export default function PaperEditorBarDoc() {
    const [name, setName] = createSignal("Welcome bot");
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperEditorBar</PaperText>
            <PaperText preset="body" as="p">
                PaperEditorBar is the bar over an editor: the name of what is open, renamed in place, over a tiny <PaperLink href="/docs/paperui/papermenubar/">PaperMenuBar</PaperLink>.
                The editor's own controls sit in the middle and its main actions at the end.
                The Blocks panel uses it, and every editor's bar should, so they all look and work the same.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                Pass the <PaperCode>name</PaperCode>, an <PaperCode>onRename</PaperCode> that saves it, and the menus as <PaperCode>PaperMenuBarMenu</PaperCode> elements.
                Put actions in <PaperCode>end</PaperCode>.
            </PaperText>
            <PaperCard data-docs-demo padding="none" surface="front">
                <PaperEditorBar
                    name={name()}
                    nameLabel="Project name"
                    onRename={(next) => void setName(next)}
                    menus={
                        <>
                            <PaperMenuBarMenu label="Project">
                                <PaperContextMenuItem icon="edit" onClick={() => undefined}>Rename</PaperContextMenuItem>
                                <PaperSeparator role="separator" />
                                <PaperContextMenuItem icon="delete" danger onClick={() => undefined}>Delete</PaperContextMenuItem>
                            </PaperMenuBarMenu>
                            <PaperMenuBarMenu label="File">
                                <PaperContextMenuItem icon="file_export" onClick={() => undefined}>Export</PaperContextMenuItem>
                            </PaperMenuBarMenu>
                        </>
                    }
                    end={
                        <PaperEffect>
                            <PaperButton variant="primary" onClick={() => undefined}>
                                <PaperIcon>play_arrow</PaperIcon>
                                Run
                            </PaperButton>
                        </PaperEffect>
                    }
                />
            </PaperCard>
            <PaperCode block language="tsx">
{`import {
    PaperButton,
    PaperContextMenuItem,
    PaperEditorBar,
    PaperEffect,
    PaperIcon,
    PaperMenuBarMenu,
    PaperSeparator,
} from "@mileniumhq/paperui";

export function ProjectBar(props: {
    name: string;
    onRename: (name: string) => Promise<void>;
    onDelete: () => void;
    onExport: () => void;
    onRun: () => void;
}) {
    return (
        <PaperEditorBar
            name={props.name}
            nameLabel="Project name"
            onRename={props.onRename}
            menus={
                <>
                    <PaperMenuBarMenu label="Project">
                        <PaperContextMenuItem icon="delete" danger onClick={props.onDelete}>Delete</PaperContextMenuItem>
                    </PaperMenuBarMenu>
                    <PaperMenuBarMenu label="File">
                        <PaperContextMenuItem icon="file_export" onClick={props.onExport}>Export</PaperContextMenuItem>
                    </PaperMenuBarMenu>
                </>
            }
            end={
                <PaperEffect>
                    <PaperButton variant="primary" onClick={props.onRun}>
                        <PaperIcon>play_arrow</PaperIcon>
                        Run
                    </PaperButton>
                </PaperEffect>
            }
        />
    );
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="props">Props</PaperText>
            <PaperText preset="body" as="p">
                PaperEditorBarProps extends <PaperCode>JSX.HTMLAttributes&lt;HTMLDivElement&gt;</PaperCode>. Other props land on the bar.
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
                        <td>No default (required)</td>
                        <td>The name of what is open. It also names the menu bar.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>nameLabel</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default (required)</td>
                        <td>The name field's accessible name, such as "Project name".</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onRename</PaperCode></td>
                        <td><PaperCode>(name: string) =&gt; Promise&lt;unknown&gt; | void</PaperCode></td>
                        <td>No default</td>
                        <td>Makes the name a field that renames in place. Without it, the name is plain text.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>maxLength</PaperCode></td>
                        <td><PaperCode>number</PaperCode></td>
                        <td>No default</td>
                        <td>The longest name the field takes.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>disabled</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td>No default (off)</td>
                        <td>Locks the name field.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>start</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>Before the name, such as a Back button.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>beside</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>On the name's line, after it, such as the computer a project runs on.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>menus</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default (required)</td>
                        <td><PaperCode>PaperMenuBarMenu</PaperCode> elements, drawn tiny under the name.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>center</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>Centered on the bar however wide the sides are, such as a width switch.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>end</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>At the end of the bar, such as Run or Publish.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>The name looks like a title until hovered or focused, then shows a field border. It grows with the name.</li>
                <li>Enter or leaving the field saves. Escape puts the name back. An empty or unchanged name saves nothing.</li>
                <li>If <PaperCode>onRename</PaperCode> rejects, the old name comes back and a toast shows why.</li>
                <li>A new <PaperCode>name</PaperCode> from outside shows at once, unless someone is typing in the field.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
