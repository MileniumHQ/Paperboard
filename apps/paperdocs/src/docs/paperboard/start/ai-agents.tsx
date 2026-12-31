import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperText,
} from "@mileniumhq/paperui";

export default function AiAgentsDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Use Paperboard from an AI agent</PaperText>
            <PaperText preset="body" as="p">
                AI agents like Claude Code and Codex can use your panels on all your computers, such as starting a game server. Paperboard has to be open.
            </PaperText>
            <PaperText preset="body" as="p">In Claude Code:</PaperText>
            <PaperCode block language="sh">
{`claude mcp add paperboard -- npx -y @mileniumhq/paperboard mcp`}
            </PaperCode>
            <PaperText preset="body" as="p">In Codex:</PaperText>
            <PaperCode block language="sh">
{`codex mcp add paperboard -- npx -y @mileniumhq/paperboard mcp`}
            </PaperCode>
            <PaperText preset="body" as="p">
                On Windows, put <PaperCode>cmd /c</PaperCode> before <PaperCode>npx</PaperCode>, for example:
            </PaperText>
            <PaperCode block language="sh">
{`claude mcp add paperboard -- cmd /c npx -y @mileniumhq/paperboard mcp`}
            </PaperCode>
            <PaperText preset="body" as="p">
                Other agents take the command <PaperCode>npx -y @mileniumhq/paperboard mcp</PaperCode> in their MCP settings.
            </PaperText>
            <PaperText preset="body" as="p">
                For what should happen while the agent is gone, such as a message each time that a player joins, it can write a script that Paperboard keeps running. See <PaperLink href="/docs/paperboard/scripts/">Keep scripts running</PaperLink>.
            </PaperText>
            <PaperText preset="body" as="p">
                It can also make a new panel for you. See <PaperLink href="/docs/developers/agents/">Build with an agent</PaperLink>.
            </PaperText>
            <PaperText preset="body" as="p">
                The agent can do anything you can in Paperboard, so only add it to agents you trust.
            </PaperText>
        </PaperFlex>
    );
}
