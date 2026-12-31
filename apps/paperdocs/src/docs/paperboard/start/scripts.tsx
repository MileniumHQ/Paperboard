import {
    PaperFlex,
    PaperLink,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function ScriptsDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Keep scripts running</PaperText>
            <PaperText preset="body" as="p">
                Scripts are small programs of your own that keep going, such as a bot in your Minecraft server. The <b>Scripts</b> tab in Settings shows what each one does, who made it and whether it's running.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="ask-an-agent">Ask an agent for one</PaperText>
            <PaperTextList ordered>
                <li><PaperLink href="/docs/paperboard/ai-agents/">Add Paperboard to your agent</PaperLink>.</li>
                <li>Say what you want, such as "greet everyone who joins my Minecraft server".</li>
                <li>The agent writes the script and starts it. It shows up in the Scripts tab, with the agent's name.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="add-your-own">Add your own</PaperText>
            <PaperTextList ordered>
                <li>In <b>Settings</b>, open <b>Scripts</b>, select <b>Add Script</b> and pick the file.</li>
                <li>Choose an icon, say what it does and who made it, and select <b>Add</b>.</li>
                <li>Turn it on.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                It can be TypeScript, JavaScript, Python, Shell, PowerShell, Ruby, Lua, PHP, Go or Rust. What runs that language has to be installed on the computer. To write one, see <PaperLink href="/docs/developers/scripts/">Use Paperboard from a script</PaperLink>.
            </PaperText>
            <PaperText preset="body" as="p">
                A script can do anything you can on that computer, so only add ones you trust.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="while-it-runs">While it runs</PaperText>
            <PaperTextList>
                <li>A script that's on starts with Paperboard. If it fails, it starts again by itself, and the tab says why.</li>
                <li>If one keeps failing, a number shows beside <b>Settings</b> on Home. Ask your agent to fix it: it can read what the script printed.</li>
                <li>One that finishes right away turns itself off. Scripts are for what keeps going.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
