import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function AiAgentsDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Use Paperboard from an AI agent</PaperText>
            <PaperText preset="body" as="p">
                An AI agent such as Claude Code or Codex can use your panels through MCP.
                It can do what your panels' <PaperLink href="/docs/paperboard/blocks/">blocks</PaperLink> do: start a game server, save a file to Drive, turn on a bot, or add a panel, on this computer and every computer paired with it.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="add-it">Add it to your agent</PaperText>
            <PaperText preset="body" as="p">
                Paperboard has to be running. Your agent starts Paperboard&apos;s MCP server with this command:
            </PaperText>
            <PaperCode block language="sh">
{`npx -y @mileniumhq/paperboard mcp`}
            </PaperCode>
            <PaperText preset="body" as="p">In Claude Code:</PaperText>
            <PaperCode block language="sh">
{`claude mcp add paperboard -- npx -y @mileniumhq/paperboard mcp`}
            </PaperCode>
            <PaperText preset="body" as="p">In Codex:</PaperText>
            <PaperCode block language="sh">
{`codex mcp add paperboard -- npx -y @mileniumhq/paperboard mcp`}
            </PaperCode>
            <PaperText preset="body" as="p">
                Other agents take it in their MCP settings: the command <PaperCode>npx</PaperCode>, with the arguments <PaperCode>-y @mileniumhq/paperboard mcp</PaperCode>.
                On a computer that runs the <PaperLink href="/docs/paperboard/server-daemon/">server daemon</PaperLink>, the command is <PaperCode>papercrane mcp</PaperCode>.
            </PaperText>
            <PaperText preset="body" as="p">
                The agent can do anything you can do in Paperboard, so only add it to agents you trust.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="tools">What the agent gets</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Tool</th>
                        <th>What it does</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td><PaperCode>search_blocks</PaperCode></td><td>Finds blocks across your computers and panels, and shows one in full.</td></tr>
                    <tr><td><PaperCode>block_choices</PaperCode></td><td>Lists what an input can be right now, such as your servers or a bot&apos;s channels.</td></tr>
                    <tr><td><PaperCode>block_field</PaperCode></td><td>Reads one detail of something a block gave, such as a server&apos;s status.</td></tr>
                    <tr><td><PaperCode>read_block</PaperCode></td><td>Reads a value, such as the files in a folder.</td></tr>
                    <tr><td><PaperCode>run_block</PaperCode></td><td>Runs a step, such as Start Server.</td></tr>
                    <tr><td><PaperCode>run_dangerous_block</PaperCode></td><td>Runs a step that can&apos;t be taken back, such as Empty Trash or Run Shell Command.</td></tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                A step that deletes something for good or runs a command only runs through <PaperCode>run_dangerous_block</PaperCode>.
                Agents can ask you before they use it: allow <PaperCode>run_block</PaperCode> and leave <PaperCode>run_dangerous_block</PaperCode> to ask.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="computers">Other computers</PaperText>
            <PaperText preset="body" as="p">
                Ask the agent to use another computer by its name, such as &quot;start the server on my desktop&quot;.
                If that computer is off, nothing runs there and nothing waits to: the agent is told right away.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="secrets-and-files">Secrets and files</PaperText>
            <PaperTextList>
                <li>The agent never sees a secret a block gives, such as a bot&apos;s token. A secret you give it to pass to a block, like a new token, reaches the block and isn&apos;t kept.</li>
                <li>A file a block gives, such as a zipped folder, shows as its name, type and size. The agent can hand it to another block, such as Save File in Drive.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
