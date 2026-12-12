import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function BlocksApiDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">blocksApi</PaperText>
            <PaperText preset="body" as="p">
                blocksApi registers what a panel offers the Blocks panel, and is how the Blocks panel lists, runs and reads it.
                A panel can also register <PaperLink href="#templates">templates</PaperLink>: flows of its blocks that a new Blocks project starts with.
                Agents use the same blocks as tools, and any other panel can run them.
                A panel's own page uses it too, for the <PaperCode>internal</PaperCode> blocks that <PaperLink href="/docs/paperapi/service/">definePanelService</PaperLink> makes of its <PaperCode>calls</PaperCode>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="kinds">Four kinds of block</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Kind</th>
                        <th>In Blocks</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td>Event</td><td>A block a flow starts from, such as a player joining. Each value it fires with is a typed value inside the flow, in its gear.</td></tr>
                    <tr><td>Command</td><td>A step that does something, such as kicking a player. What it gives back is in its gear: the value, and each of its type's fields.</td></tr>
                    <tr><td>Value</td><td>A value block for state the panel keeps, such as the player count. It only reads.</td></tr>
                    <tr><td>Type</td><td>What a value is, such as a Player. Its fields become properties: one "[field] of [value]" block.</td></tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                A read that has no effect is a value or a property, never a command. That keeps flows short: a flow uses the count where it needs it, instead of a step that fetches it first.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCode block language="tsx">
{`import { blocksApi } from "@mileniumhq/paperapi";

// the panel's categories and types, once
await blocksApi.panel().register({
    categories: [{ name: "Players", icon: "group" }],
    types: [{ id: "player", name: "Player", icon: "person", base: "text" }],
});

// each instance (one game server, one bot) is a project with its own blocks
const server = await blocksApi.defineProject({ id: "s1", name: "Survival", icon: "dns" });
await server.register({
    values: [{
        id: "player-count",
        name: "Player Count",
        type: "number",
        changes: true,
        read: () => state.onlinePlayers.length,
    }],
    commands: [{
        id: "kick-player",
        name: "Kick Player",
        text: "Kick {player} because {reason}",
        inputs: {
            player: { type: "player", name: "Player" },
            reason: { type: "text", name: "Reason", optional: true },
        },
        run: ({ player, reason }) => kick(player, reason),
    }],
    events: [{
        id: "player-joined",
        name: "When a Player Joins",
        values: { player: { type: "player", name: "Player" } },
    }],
});

// later, as things happen
await server.fire("player-joined", { player: "pxlkt" });
await server.changed("player-count");`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="registering">Registering</PaperText>
            <PaperCode block language="tsx">
{`blocksApi.panel(panelId?: string): BlocksHandle;
blocksApi.defineProject(project: BlockProjectDefinition, panelId?: string): Promise<BlocksProjectHandle>;

interface BlocksHandle {
    /** a function that builds the set is called again when the language changes */
    register(set: BlockSet | (() => BlockSet | Promise<BlockSet>)): Promise<void>;
    /** the set is everything the handle offers: what it registered before and leaves out goes */
    replace(set: BlockSet | (() => BlockSet | Promise<BlockSet>)): Promise<void>;
    unregister(kind: "type" | "command" | "value" | "event" | "template", id: string): Promise<void>;
    fire(event: string, payload: Record<string, unknown>): Promise<void>;
    changed(value: string): Promise<void>;
    /** hears whether a switched-on flow listens for the event, now and each time that changes; returns the stop */
    onListening(event: string, listener: (listening: boolean) => void, onError: (err: unknown) => void): () => void;
}

interface BlocksProjectHandle extends BlocksHandle {
    update(project: { name: string; icon?: string; image?: string }): Promise<void>;
    remove(): Promise<void>;
}

interface BlockProjectDefinition {
    id: string;
    name: string;
    icon?: string;
    image?: string;
}

interface BlockSet {
    categories?: { name: string; icon: string }[];
    types?: BlockTypeDefinition[];
    commands?: BlockCommandDefinition[];
    values?: BlockValueDefinition[];
    events?: BlockEventDefinition[];
    templates?: BlockTemplateDefinition[];
}`}
            </PaperCode>
            <PaperText preset="body" as="p">
                When a set's names come from <PaperCode>t()</PaperCode>, register the function that builds it: <PaperCode>{"register(() => ({ commands }))"}</PaperCode>. Paperboard calls it again when the person picks another language, so the blocks are named in that one; blocks unregistered since stay gone.
            </PaperText>
            <PaperTextList>
                <li><PaperCode>register</PaperCode> checks the whole set first, and a broken definition registers nothing. The error says what to fix: <PaperCode>Command "kick" text names {"{who}"}, which is not one of its inputs</PaperCode>.</li>
                <li>A block that can't work where it is isn't offered there. When what a project can do changes, such as the software a server runs, register what it can do now with <PaperCode>replace</PaperCode>: what the handle registered before and the new set leaves out is unregistered. Don't register a block that only refuses when it runs.</li>
                <li>Types belong to the panel, so only <PaperCode>blocksApi.panel()</PaperCode> registers them. Its projects use them.</li>
                <li>Templates belong to the panel too, and only <PaperCode>blocksApi.panel()</PaperCode> registers them.</li>
                <li>Categories belong to the panel too. A block names one in <PaperCode>category</PaperCode>, and the Library heads its section with the category's <PaperCode>icon</PaperCode>, a Material Symbols name. Register them before the blocks that name them. A category with no declaration gets a plain heading.</li>
                <li>A project's blocks are its own, and its section in the Blocks toolbox shows them. <PaperCode>remove</PaperCode> takes them all away.</li>
                <li>The Blocks project menu shows a project by <PaperCode>image</PaperCode> when it has one, else by <PaperCode>icon</PaperCode>, a Material Symbols name. Give it the picture your panel shows for the project, such as a server's icon.</li>
                <li><PaperCode>image</PaperCode> is a path in the panel's folder, such as <PaperCode>/assets/games/minecraft/icon.webp</PaperCode>, or a base64 <PaperCode>data:image</PaperCode> URL of a PNG, WebP, JPEG or GIF. It is at most 512 KB. Any other value is refused with <PaperCode>{`Project "s1"'s picture must be an image file in the panel's folder or a base64 data:image URL`}</PaperCode>.</li>
                <li><PaperCode>fire</PaperCode> checks the payload against the values the event declares, and <PaperCode>changed</PaperCode> needs a value with <PaperCode>changes: true</PaperCode>. Both refuse before anything is sent.</li>
                <li>Use <PaperCode>onListening</PaperCode> when hearing an event costs something, such as watching folders for files. Do that work only while a flow listens. The listener hears <PaperCode>false</PaperCode> at first when no flow does. A project's event is heard apart from the panel's.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="types">Types</PaperText>
            <PaperText preset="body" as="p">
                Every input, output, value and field names its type.
            </PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Type</th>
                        <th>A value is</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td><PaperCode>text</PaperCode>, <PaperCode>number</PaperCode>, <PaperCode>boolean</PaperCode></td><td>A string, a finite number, true or false.</td></tr>
                    <tr><td><PaperCode>timestamp</PaperCode>, <PaperCode>duration</PaperCode></td><td>Milliseconds: since 1970, or long.</td></tr>
                    <tr><td><PaperCode>color</PaperCode></td><td>A hex color, such as <PaperCode>#3366ff</PaperCode>.</td></tr>
                    <tr><td><PaperCode>url</PaperCode></td><td>A web address.</td></tr>
                    <tr><td><PaperCode>file</PaperCode>, <PaperCode>image</PaperCode></td><td>A <PaperLink href="#files">file</PaperLink>, as big as the disk lets it be. An image is a file of an <PaperCode>image/*</PaperCode> type.</td></tr>
                    <tr><td><PaperCode>secret</PaperCode></td><td>A <PaperLink href="#secrets">key, token or password</PaperLink>, never shown.</td></tr>
                    <tr><td><PaperCode>any</PaperCode></td><td>Anything.</td></tr>
                    <tr><td><PaperCode>list&lt;type&gt;</PaperCode></td><td>A list of that type, four deep at most.</td></tr>
                    <tr><td><PaperCode>player</PaperCode></td><td>One of the panel's own types.</td></tr>
                    <tr><td><PaperCode>dev.paperboard.botcreator:channel</PaperCode></td><td>Another panel's type.</td></tr>
                </tbody>
            </PaperTable>
            <PaperCode block language="tsx">
{`interface BlockTypeDefinition<V = any> {
    id: string;
    /** what a value of the type is called, such as "Player" */
    name: string;
    description?: string;
    icon?: string;
    /** what its values are on the wire */
    base: "text" | "number" | "boolean" | "object";
    /** the toolbox section its properties sit in; "Properties" when left out */
    category?: string;
    fields?: Record<string, {
        type: TypeRef;
        name: string;
        description?: string;
        /** a value may not have it; it reads as nothing */
        optional?: boolean;
        /** resolve needs the project that asks; each project gets the field */
        perProject?: boolean;
        /** looks the field up; without it the field is the object value's own key */
        resolve?: (value: V, ctx: BlockContext) => unknown | Promise<unknown>;
    }>;
    /** the values there are now; an input of the type starts as a dropdown of them */
    choices?: (ctx: BlockContext) => BlockChoice[] | Promise<BlockChoice[]>;
}`}
            </PaperCode>
            <PaperText preset="body" as="p">
                A field without <PaperCode>resolve</PaperCode> is read off the value and costs nothing, so the value must be an object that has it.
                A field with <PaperCode>resolve</PaperCode> asks the panel, which can look it up: a channel's name from Discord.
                A text, number or boolean value has no keys, so each of its fields needs <PaperCode>resolve</PaperCode>.
            </PaperText>
            <PaperTextList>
                <li>An <PaperCode>optional</PaperCode> field may be missing from the value, or <PaperCode>resolve</PaperCode> may give back <PaperCode>null</PaperCode>: a member with no nickname. It reads as nothing, and the "has a value" block tells it apart.</li>
                <li>A type with <PaperCode>choices</PaperCode> lists its values: the servers there are, a server's online players. Every input of the type, in any panel, starts as a dropdown of them, and a block can be dropped in its place, a text block too. Give it to any type whose values can be listed, so nobody has to type an ID. <PaperCode>ctx.project</PaperCode> is set when the input's block is in one of this panel's projects. An optional input's dropdown starts on <b>none</b>, or <b>any</b> on an event.</li>
                <li>A <PaperCode>perProject</PaperCode> field depends on the project that asks: whether a player is online on this server. Each project's section in the toolbox gets its own "[field] of [value]" block for these fields, and <PaperCode>resolve</PaperCode> gets that project in <PaperCode>ctx.project</PaperCode>. It needs <PaperCode>resolve</PaperCode>.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="files">Files and images</PaperText>
            <PaperText preset="body" as="p">
                A file is a small handle, and its bytes stay with the daemon of the computer that made it, so a file is as big as the disk lets it be: a server's icon, a world's export, a plugin to install.
                Give one with <PaperCode>blockFile</PaperCode>, from bytes, a stream of them or a file on the computer.
                Read one a block was given with <PaperCode>writeBlockFile</PaperCode>, <PaperCode>blockFileStream</PaperCode> or, for a small one, <PaperCode>blockFileBytes</PaperCode>.
                These work in a panel's service, never in its page.
                A flow gets one from another panel's block, or from the web with "get [address] as a file".
            </PaperText>
            <PaperCode block language="tsx">
{`import { blockFile, blockFileBytes, writeBlockFile, type BlockFile } from "@mileniumhq/paperapi";

interface BlockFile {
    /** its file name, such as "world.zip" */
    name: string;
    /** its media type, such as "application/zip" */
    type: string;
    /** how many bytes it holds */
    size: number;
    /** what its daemon keeps it by */
    ref: string;
    /** the computer whose daemon keeps it */
    computer: string;
}

commands: [{
    id: "import-world",
    name: "Import World",
    text: "Import world {file}",
    inputs: { file: { type: "file", name: "File" } },
    run: ({ file }: { file: BlockFile }) => writeBlockFile(file, path.join(uploads, "world.zip")),
}, {
    id: "set-icon",
    name: "Set Server Icon",
    text: "Set the server icon to {icon}",
    inputs: { icon: { type: "image", name: "Icon" } },
    run: async ({ icon }: { icon: BlockFile }) => writeIcon(await blockFileBytes(icon, 1024 * 1024)),
}],
values: [{
    id: "world",
    name: "World File",
    type: "file",
    read: () => blockFile("world.zip", "application/zip", { path: worldZip }),
}],`}
            </PaperCode>
            <PaperTextList>
                <li><PaperCode>writeBlockFile(file, target)</PaperCode> replaces what was at the target only once the whole file arrived. Its folder must be there.</li>
                <li><PaperCode>blockFileBytes(file, most)</PaperCode> refuses a file bigger than <PaperCode>most</PaperCode> before reading it, naming its size. Use it only for what you have to hold in memory, as a picture you decode.</li>
                <li>A file reaches the panel it's handed to on any computer: the daemon brings it over first. A panel can read only a file it made or was handed, and none other by guessing its ref.</li>
                <li>A file lasts until the flow that got it ends, or a day after it was last used. Don't keep one: save what you need from it during the call. A flow can't put one in Data, and an event can't carry one.</li>
                <li>A socket of either type takes a file or an image. A block that takes an image refuses a file of another type when it runs: <PaperCode>{`expected an image, got world.zip, which is application/zip`}</PaperCode>.</li>
                <li>Check what's inside when it matters. The media type is what the file says it is. <PaperCode>mediaTypeOf(name)</PaperCode> gives a common file's type by its extension, for a file you make.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="secrets">Secrets</PaperText>
            <PaperText preset="body" as="p">
                A secret is a key, a token or a password a flow hands on without showing it. Like a file, it's a small handle, and its text stays with the daemon of the computer that made it.
                A person sets one in a Secret block, and the flow keeps only its name. Blocks shows it as <PaperCode>•••••</PaperCode> in its log, its errors and to agents.
                Read the one a block was given with <PaperCode>readBlockSecret</PaperCode>, and give one with <PaperCode>blockSecret</PaperCode>. These work in a panel's service, never in its page.
            </PaperText>
            <PaperCode block language="tsx">
{`import { blockSecret, readBlockSecret, type BlockSecret } from "@mileniumhq/paperapi";

commands: [{
    id: "add-bot",
    name: "Add Bot",
    text: "Add a bot with {token}",
    inputs: { token: { type: "secret", name: "Token" } },
    run: async ({ token }: { token: BlockSecret | string }) => addBot(await readBlockSecret(token)),
}],
values: [{
    id: "api-key",
    name: "API Key",
    type: "secret",
    read: () => blockSecret(apiKey),
}],`}
            </PaperCode>
            <PaperTextList>
                <li>A <PaperCode>secret</PaperCode> input's socket takes a Secret block, but a variable or an agent can still give it text, so <PaperCode>readBlockSecret</PaperCode> takes either. A <PaperCode>text</PaperCode> or <PaperCode>url</PaperCode> input given a secret gets its text.</li>
                <li>Never log, show or give back a secret's text. Keep it in <PaperLink href="/docs/developers/settings-and-secrets/">secretsApi</PaperLink> if it has to last.</li>
                <li>A panel can read only a secret it made or was handed. Like a file, it lasts until the flow that got it ends, or a day after it was last used. A flow can't put one in Data, and an event can't carry one.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="blocks">Commands, values and events</PaperText>
            <PaperCode block language="tsx">
{`interface BlockCommandDefinition {
    id: string;
    name: string;
    description?: string;
    /** the toolbox section */
    category?: string;
    icon?: string;
    /** what the block says, each input in braces where its socket sits */
    text?: string;
    inputs?: Record<string, BlockInputDefinition>;
    /** the type it gives back; leave it off when it gives nothing */
    output?: TypeRef;
    /** what it gives back is called, such as "Answer"; needed for a core type or a list */
    outputName?: string;
    /** it may give back nothing */
    outputOptional?: boolean;
    /** the panel's own: its page calls it, nothing lists it, and other panels are refused */
    internal?: boolean;
    /** it removes or stops something that isn't easily brought back */
    dangerous?: boolean;
    run: (inputs, ctx: BlockRunContext) => unknown;
}

interface BlockValueDefinition {
    id: string;
    name: string;
    // description, category, icon, text, inputs and internal as for a command
    type: TypeRef;
    /** the panel calls changed(id), so Blocks offers "when it changes" */
    changes?: boolean;
    /** it may be nothing */
    optional?: boolean;
    read: (inputs, ctx: BlockRunContext) => unknown;
}

interface BlockEventDefinition {
    id: string;
    name: string;
    // description, category, icon, text, inputs and internal as for a command
    /** what it fires with: each one a typed value in the flow */
    values?: Record<string, { type: TypeRef; name: string; description?: string; optional?: boolean }>;
    /** input -> value: the flow starts only when the value equals the input */
    filters?: Record<string, string>;
}

interface BlockContext {
    panelId: string;
    /** absent on the panel's own blocks */
    project?: string;
}

interface BlockRunContext extends BlockContext {
    /** how far the block has come, from 0 to 1; the Blocks canvas fills the block that far */
    progress(done: number): void;
    /** aborted once nobody waits for the answer: the caller gave up or went away */
    signal: AbortSignal;
}`}
            </PaperCode>
            <PaperTextList>
                <li>Ids are lowercase letters, digits and dashes. Each id is unique within its kind.</li>
                <li><PaperCode>text</PaperCode> shows each input once, in braces. Without it the block shows its name, with the inputs after it.</li>
                <li>The panel that owns a block checks every call: inputs before <PaperCode>run</PaperCode> or <PaperCode>read</PaperCode>, and the result against the declared type after. A result that isn't its type fails the block, so nothing wrong reaches the next one: <PaperCode>Lie returned: expected a number, got the text "not a number"</PaperCode>.</li>
                <li>A command is always a step. When it has an <PaperCode>output</PaperCode>, its gear opens a tray of what it gave back: the value, named by <PaperCode>outputName</PaperCode> or its type ("message"), and one block per field of its type ("message ID"). Each reads that one block's result in the run.</li>
                <li>A block that only reads, with no effect, is a value, not a command, even when it takes inputs: an Embed built from its title and text.</li>
                <li>Mark a command <PaperCode>dangerous</PaperCode> when what it does can't be taken back, such as deleting a file for good, removing a panel or running a shell command. Its tooltip in Blocks says it's a dangerous command; a flow still runs it without asking.</li>
                <li>Give every block, and every value an event fires with, a short <PaperCode>description</PaperCode>: what it does or is, with no period at the end. Blocks shows it when you point at the block, and agents read it to pick one.</li>
                <li>A filter's input and the value it compares have one type.</li>
                <li>An <PaperCode>internal</PaperCode> block is how a panel's page talks to its own service: the page calls it by name with <PaperCode>blocksApi.run</PaperCode>, <PaperCode>read</PaperCode> or <PaperCode>onEvent</PaperCode>. It is never listed, so no toolbox, flow or agent offers it, and the daemon refuses it to every other panel. It is checked like any other block. Use it for what only the panel's own page needs, such as saving a layout. What a person would automate is a normal block.</li>
                <li>A block has no time limit: it runs until <PaperCode>run</PaperCode> or <PaperCode>read</PaperCode> settles. For work that takes a while, such as a download or a backup, call <PaperCode>ctx.progress(done)</PaperCode> with how far it is, from 0 to 1, as often as it changes. The running block on the Blocks canvas fills with the dark shade of its colour from the left, as far as that. At most ten updates a second reach the canvas, and a repeated value is dropped. Anything but a number from 0 to 1 throws. A block that never calls it shows no fill.</li>
                <li>When nobody waits for the answer anymore (a flow was stopped, a caller's wait ran out, or the caller went away), <PaperCode>ctx.signal</PaperCode> aborts with why. Work that takes a while can stop there: hand it to <PaperLink href="/docs/paperapi/backups/">backupApi.create</PaperLink> or <PaperLink href="/docs/paperapi/file/">fileApi.download</PaperLink>, and the daemon stops them too. What the block answers after is dropped.</li>
                <li>A value with <PaperCode>optional</PaperCode>, or a command with <PaperCode>outputOptional</PaperCode>, may give back <PaperCode>null</PaperCode> or nothing when there's nothing to give: the world of a server that has none yet. It reads as nothing, and the "has a value" block tells it apart. Without it, nothing fails the block like any other wrong result. Don't throw for a value that can rightly be missing, and don't give back empty text or a placeholder in its place.</li>
                <li>An <PaperCode>optional</PaperCode> event value may be left out of a firing, or be <PaperCode>null</PaperCode>: the channel someone left, when they only joined. Inside the flow it reads as nothing. Don't fire empty text in its place.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="inputs">Inputs</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Field</th>
                        <th>Type</th>
                        <th>What it does</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td><PaperCode>type</PaperCode></td><td><PaperCode>TypeRef</PaperCode></td><td>Required. What the socket takes. The empty socket shows the type's name, so there is no placeholder.</td></tr>
                    <tr><td><PaperCode>name</PaperCode></td><td><PaperCode>string</PaperCode></td><td>Required. The input's name, and the name in its errors.</td></tr>
                    <tr><td><PaperCode>description</PaperCode></td><td><PaperCode>string</PaperCode></td><td>More about the value.</td></tr>
                    <tr><td><PaperCode>optional</PaperCode></td><td><PaperCode>boolean</PaperCode></td><td>The block runs without it. Without this, an empty input is refused: <PaperCode>"Player" is required</PaperCode>.</td></tr>
                    <tr><td><PaperCode>choices</PaperCode></td><td><PaperCode>{"BlockChoice[] | (ctx, inputs) => BlockChoice[]"}</PaperCode></td><td>A dropdown of these, in the input's socket: a variable or any block can take its place. A function is asked each time the dropdown opens and each time the block runs, so it follows what the panel has now, such as the game rules of the installed version. A choice that's gone stays in a saved flow, and running it says so.</td></tr>
                    <tr><td><PaperCode>anyValue</PaperCode></td><td><PaperCode>boolean</PaperCode></td><td>With <PaperCode>choices</PaperCode>: they're suggestions, and the input takes any value of its type too, such as a map that isn't installed yet. The dropdown ends in <b>other…</b>, which asks for one.</td></tr>
                    <tr><td><PaperCode>follows</PaperCode></td><td><PaperCode>string[]</PaperCode></td><td>With a choices function: the block's other inputs it lists by, such as the software a version is of. Changing one in the editor moves a picked value the new choices don't hold.</td></tr>
                    <tr><td><PaperCode>default</PaperCode></td><td><PaperCode>string | number | boolean</PaperCode></td><td>What a new block holds, and what a call that leaves the input out gets. It's checked against the input when registered.</td></tr>
                    <tr><td><PaperCode>min</PaperCode>, <PaperCode>max</PaperCode>, <PaperCode>integer</PaperCode></td><td><PaperCode>number</PaperCode>, <PaperCode>boolean</PaperCode></td><td>Limits on a number, timestamp or duration.</td></tr>
                    <tr><td><PaperCode>maxLength</PaperCode></td><td><PaperCode>number</PaperCode></td><td>Most characters in text.</td></tr>
                </tbody>
            </PaperTable>

            <PaperText preset="body" as="p">
                A choices function gets the block's other inputs as its second argument, so one dropdown can follow another: the versions of the software picked beside it.
                While the dropdown is open in the editor, they're the inputs set to a value on the canvas, and any that hold a block or nothing are left out. When the block runs, they're all of its inputs.
                Name the ones it lists by in <PaperCode>follows</PaperCode>: changing one of them on the canvas moves the dropdown to the first choice the new inputs offer, when they don't offer the one it holds; with nothing offered, it holds nothing, unless its choices are suggestions. Any other edit leaves its value as it is.
                List what fits what's known, and don't refuse a missing input: list everything, or nothing until it's set.
            </PaperText>
            <PaperCode block language="tsx">
{`inputs: {
    software: { type: "text", name: "Software", choices: [{ label: "Paper", value: "paper" }, { label: "Fabric", value: "fabric" }] },
    version: {
        type: "text",
        name: "Version",
        choices: async (ctx, { software }) => (software ? await versionsOf(String(software)) : []).map((v) => ({ label: v, value: v })),
        follows: ["software"],
    },
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="templates">Templates</PaperText>
            <PaperText preset="body" as="p">
                A template is a flow that Blocks' <b>New project</b> offers, made of the panel's own blocks. It says what starts the flow, its steps, and what the steps' inputs start as. Blocks makes the project from the blocks the panel has registered at that moment.
            </PaperText>
            <PaperCode block language="tsx">
{`await blocksApi.panel().register({
    types: [serverType],
    commands: [restartServer],
    templates: [
        {
            id: "nightly-restart",
            name: "Restart a game server every night",
            description: "Every day at 04:00, restarts your first game server. Pick another on its block",
            icon: "restart_alt",
            // offered once a server exists; the Server input starts as the first one
            needs: "server",
            when: { everyDay: "04:00" },
            steps: [{ command: "restart-server" }],
        },
        {
            id: "backup-failed",
            name: "Log when a backup fails",
            description: "Says in the Console which game server's backup failed, and why",
            icon: "error",
            needs: "server",
            // one flow per server, on that server's own event
            eachProject: true,
            when: { event: "backup-failed" },
            steps: [{ log: "{project}'s backup failed: {error}" }],
        },
    ],
});

interface BlockTemplateDefinition {
    id: string;
    name: string;
    description: string;
    icon: string;
    when: { event: string; inputs?: Record<string, string | number | boolean> } | { everyDay: string };
    steps: ({ command: string; inputs?: Record<string, string | number | boolean> } | { log: string })[];
    needs?: string;
    eachProject?: boolean;
}`}
            </PaperCode>
            <PaperTextList>
                <li><PaperCode>when</PaperCode> is one of the panel's events, or <PaperCode>everyDay</PaperCode> with a time on a 24-hour clock, such as <PaperCode>04:00</PaperCode>.</li>
                <li>A step is one of the panel's commands, or a <PaperCode>log</PaperCode> line for the project's Console. In a log, <PaperCode>{"{error}"}</PaperCode> is a value the event fires, and <PaperCode>{"{project}"}</PaperCode> is the project's name.</li>
                <li><PaperCode>inputs</PaperCode> are what an event's or a command's inputs start as. An input left out starts as it does in the Library.</li>
                <li><PaperCode>needs</PaperCode> names one of the panel's types that lists its values. Until it lists one, New project shows the template greyed out with <PaperCode>Make a server in Game Server first</PaperCode>. Each required input of the type that the template leaves out starts as the first value.</li>
                <li><PaperCode>eachProject</PaperCode> makes one flow for each of the panel's projects, with each project's own event and commands.</li>
                <li>A template that names a block the panel doesn't have registered says so in New project instead of being made: <PaperCode>{`Game Server has no command "restart-server"; update it`}</PaperCode>.</li>
                <li>A template is checked when registered, like a block: <PaperCode>{`Template "nightly-restart" runs every day at "4am", which isn't a time of day as 04:00`}</PaperCode>. While the panel isn't running, its templates aren't offered.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="using">Using blocks</PaperText>
            <PaperText preset="body" as="p">
                This is how the Blocks panel works, and any panel can do the same.
            </PaperText>
            <PaperCode block language="tsx">
{`blocksApi.list(panelId?: string): Promise<BlockInfo[]>;
blocksApi.projects(panelId?: string): Promise<BlockProjectInfo[]>;
/** every panel's templates, as { panelId, template } */
blocksApi.templates(panelId?: string): Promise<BlockTemplateInfo[]>;

blocksApi.run<T>(panelId, command, inputs?, options?: BlockRunOptions): Promise<T>;
blocksApi.read<T>(panelId, value, inputs?, options?: BlockRunOptions): Promise<T>;
/** typeRef is "panel.id:type"; a perProject field needs options.project */
blocksApi.property<T>(typeRef, field, value, options?: BlockCallOptions & { project?: string }): Promise<T>;
/** a dropdown's choices now, for an input whose choices are a function; options.inputs are the block's other inputs */
blocksApi.choices(panelId, entry, input, options?: BlockCallOptions & { inputs?: Record<string, unknown> }): Promise<BlockChoice[]>;
/** a type's values now, for a type with choices; in one of its panel's projects when given */
blocksApi.typeChoices(typeRef, options?: BlockCallOptions & { project?: string }): Promise<BlockChoice[]>;

blocksApi.onEvent(panelId, event, callback: (payload) => void, project?, computer?): () => void;
blocksApi.onChange(panelId, value, callback: () => void, project?): () => void;
blocksApi.onRegistryChange(callback): () => void;

interface BlockCallOptions {
    /** the computer the panel is asked on, from a page or a service; its own when left out */
    computer?: string;
    /** milliseconds to wait before the call is cancelled; null waits for the answer */
    timeoutMs?: number | null;
    /** cancels the call when it aborts */
    signal?: AbortSignal;
}

interface BlockRunOptions extends BlockCallOptions {
    project?: string;
    /** hears how far the block has come, from 0 to 1, each time its panel says */
    onProgress?: (done: number) => void;
}

interface BlockInfo {
    panelId: string;
    /** "kind.id", or "project/kind.id" */
    entry: string;
    project?: string;
    schema: BlockSchema;
}`}
            </PaperCode>
            <PaperTextList>
                <li>Internal blocks and templates are left out of <PaperCode>list</PaperCode>. A listed schema is the definition without its code, with every custom type named by its panel: <PaperCode>dev.paperboard.gameserver:player</PaperCode>. A field the panel looks up is marked <PaperCode>resolved: true</PaperCode>.</li>
                <li><PaperCode>run</PaperCode>, <PaperCode>read</PaperCode> and <PaperCode>property</PaperCode> wait as long as the block takes, unless given a <PaperCode>timeoutMs</PaperCode>. <PaperCode>choices</PaperCode> and <PaperCode>typeChoices</PaperCode> wait 30 seconds. A call settles when the panel answers, or fails when the panel's service stops or goes away.</li>
                <li>A call whose <PaperCode>timeoutMs</PaperCode> runs out, or whose <PaperCode>signal</PaperCode> aborts, is cancelled: it rejects at once, and the block's <PaperCode>ctx.signal</PaperCode> aborts. One that ran out says <PaperCode>The panel didn't answer in 30 s, so the call was cancelled</PaperCode>.</li>
                <li><PaperCode>computer</PaperCode> runs the block on another paired computer, from a page or a service alike: the call goes through this computer's Paperboard Server, as the caller's panel, and its progress comes back the same way. It fails when that computer can't be reached, when it doesn't have the panel, or when the link to it drops while the block runs. A service naming its own computer runs the block here.</li>
                <li><PaperCode>onProgress</PaperCode> hears a block's <PaperCode>ctx.progress</PaperCode>, at most ten times a second. Only the call that asked hears it.</li>
                <li>A change says only that the value changed. Read it again for the new one.</li>
                <li>An input whose choices are a function, and a type with choices, are listed with <PaperCode>dynamicChoices: true</PaperCode> and no choices.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="testing">Testing</PaperText>
            <PaperText preset="body" as="p">
                <PaperCode>memoryBlocks</PaperCode> is a Blocks registry in memory, for a panel's tests. Hand its handle to the code that registers, and it checks everything the daemon's registry would: definitions, inputs, results and payloads. Every request and answer goes through JSON, as it would over the wire.
            </PaperText>
            <PaperCode block language="tsx">
{`import { memoryBlocks } from "@mileniumhq/paperapi";

const fired: unknown[] = [];
const blocks = memoryBlocks("dev.paperboard.gameserver", {
    fired: (event, payload, project) => fired.push({ event, payload, project }),
    changed: (value, project) => {},
});
await blocks.panel.register({ types });
const server = await blocks.defineProject({ id: "s1", name: "Survival" });
await server.register(serverBlocks);

await blocks.run("kick-player", { player: "pxlkt" }, { project: "s1" });
await blocks.read("player-count", {}, { project: "s1" });
await blocks.property("player", "online", "pxlkt", { project: "s1" });
await blocks.choices("s1/command.set-game-rule", "rule");
await blocks.choices("s1/command.install-software", "version", { software: "paper" });
blocks.templates(); // the templates registered, as blocksApi.templates() lists them
const stop = blocks.listen("player-joined", { project: "s1" }); // a flow listens, for onListening, until stop()`}
            </PaperCode>
        </PaperFlex>
    );
}
