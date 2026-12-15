import { createSignal, Show } from "solid-js";
import {
    PaperButton,
    PaperCard,
    PaperCode,
    PaperDropZone,
    PaperFlex,
    PaperIcon,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PaperDropZoneDoc() {
    const [file, setFile] = createSignal<string | null>(null);
    let input!: HTMLInputElement;
    const take = (files: File[]) => setFile(files[0]?.name ?? null);
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperDropZone</PaperText>
            <PaperText preset="body" as="p">
                PaperDropZone is a place to press or drop a file. Empty, it is a dashed outline around what you put in it.
                Filled, it shows what it holds, such as a picture, and the same press or drop replaces it.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                It doesn't open a file picker itself: <PaperCode>onPick</PaperCode> does, the usual way for the panel.{" "}
                <PaperCode>onDrop</PaperCode> gets every dropped file; take the ones that fit and show an error when none do.
                Drop a file on this one, or press it.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <input ref={input} type="file" hidden onChange={() => take([...(input.files ?? [])])} />
                <PaperDropZone
                    label="Choose file"
                    onPick={() => input.click()}
                    onDrop={take}
                    actions={
                        <Show when={file()}>
                            <PaperButton size="small" variant="text" icon title="Remove file" aria-label="Remove file" onClick={() => setFile(null)}>
                                <PaperIcon>delete</PaperIcon>
                            </PaperButton>
                        </Show>
                    }
                >
                    <PaperFlex direction="column" align="center" gap="half">
                        <PaperIcon>upload_file</PaperIcon>
                        <PaperText preset="label">{file() ?? "Choose file"}</PaperText>
                        <PaperText preset="hint">or drop one here</PaperText>
                    </PaperFlex>
                </PaperDropZone>
            </PaperCard>
            <PaperCode block language="tsx">
{`import { PaperDropZone, PaperFlex, PaperIcon, PaperText } from "@mileniumhq/paperui";

<PaperDropZone label="Choose image" onPick={pickImage} onDrop={dropImages}>
    <PaperFlex direction="column" align="center" gap="half">
        <PaperIcon>add_photo_alternate</PaperIcon>
        <PaperText preset="label">Choose image</PaperText>
        <PaperText preset="hint">or drop one here</PaperText>
    </PaperFlex>
</PaperDropZone>`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="filled">Filled</PaperText>
            <PaperText preset="body" as="p">
                With <PaperCode>filled</PaperCode> what it holds goes edge to edge with a solid hairline, and its <PaperCode>label</PaperCode> shows over it on hover or focus.
                Put buttons for it, such as Remove, in <PaperCode>actions</PaperCode>: they sit on a small chip over the top-right corner, so use the <PaperCode>text</PaperCode> variant.
                Builder's image picker is one.
            </PaperText>
            <PaperCode block language="tsx">
{`<PaperDropZone
    label="Replace image"
    filled
    busy={uploading()}
    onPick={pickImage}
    onDrop={dropImages}
    actions={
        <PaperButton size="small" variant="text" icon title="Remove image" aria-label="Remove image" onClick={remove}>
            <PaperIcon>delete</PaperIcon>
        </PaperButton>
    }
>
    <img src={url()} alt="" />
</PaperDropZone>`}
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
                        <td><PaperCode>label</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>Required, no default</td>
                        <td>What pressing or dropping does. The accessible name and tooltip, and the text over it when filled.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onPick</PaperCode></td>
                        <td><PaperCode>() =&gt; void</PaperCode></td>
                        <td>Required, no default</td>
                        <td>Pressed: ask for a file, such as with a file picker.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onDrop</PaperCode></td>
                        <td><PaperCode>(files: File[]) =&gt; void</PaperCode></td>
                        <td>Required, no default</td>
                        <td>Files were dropped on it. Only drags that carry files light it up.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>filled</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>What it shows fills it edge to edge, as above.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>busy</PaperCode></td>
                        <td><PaperCode>boolean</PaperCode></td>
                        <td><PaperCode>false</PaperCode></td>
                        <td>What was given is still arriving: a loader covers it, and presses and drops are ignored.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>actions</PaperCode></td>
                        <td><PaperCode>JSX.Element</PaperCode></td>
                        <td>No default</td>
                        <td>Buttons over its top-right corner, outside the press.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>class</PaperCode></td>
                        <td><PaperCode>string</PaperCode></td>
                        <td>No default</td>
                        <td>Added to the outer element.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>While files are dragged over it, the outline and a light wash turn the action color.</li>
                <li>A file dropped next to it, not on it, is left to the page.</li>
                <li>For a file the user types a path for, or a folder, use a <PaperLink href="/docs/paperui/paperbutton/">PaperButton</PaperLink> instead.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
