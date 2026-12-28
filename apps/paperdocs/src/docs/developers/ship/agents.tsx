import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

const PROMPT = `Make me a Paperboard panel that keeps an eye on my websites. I add an address, it checks each one every minute, and I can see at a glance which are up. Add it to my Paperboard when it's done.`;

export default function AgentsGuideDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Build with an agent</PaperText>
            <PaperText preset="body" as="p">
                A coding agent can make a panel for you and add it to Paperboard through Paperboard's MCP.
                It gets the guide, a small panel to start from, and what the finished page shows, so it can check its own work.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="before-you-start">Before you start</PaperText>
            <PaperTextList>
                <li>Paperboard is open on the same computer as the agent.</li>
                <li>The agent has Paperboard's MCP. See <PaperLink href="/docs/paperboard/ai-agents/">Use Paperboard from an AI agent</PaperLink>.</li>
                <li><PaperLink href="https://bun.sh">Bun</PaperLink> is installed. The agent builds the panel with it.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="ask">Ask for a panel</PaperText>
            <PaperText preset="body" as="p">
                Say what you want to see and do, in your own words. The agent needs no instructions about Paperboard:
            </PaperText>
            <PaperCode block language="text">{PROMPT}</PaperCode>
            <PaperText preset="body" as="p">
                Then ask for changes the same way. The agent replaces the panel each time, and what you saved in it stays.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="tools">What the agent uses</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Tool</th>
                        <th>What it does</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td><PaperCode>panel_guide</PaperCode></td><td>Gives the text of <PaperLink href="/docs/developers/own-panel/">Make your own panel</PaperLink>, as it is for the version of Paperboard you run.</td></tr>
                    <tr><td><PaperCode>start_panel</PaperCode></td><td>Writes a small panel that works into a new folder, with the types of every PaperUI component.</td></tr>
                    <tr><td><PaperCode>import_panel</PaperCode></td><td>Adds the built panel or replaces the one added before, opens its page once, and says what it shows and which props are wrong. When the panel doesn't start, it says what the program printed, and the version before stays.</td></tr>
                    <tr><td><PaperCode>use_panel</PaperCode></td><td>Presses and fills in what the agent names, as a person would, and says what the page shows then. It works only on uploaded panels.</td></tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="review">What you check yourself</PaperText>
            <PaperTextList>
                <li>The agent reads the page as text. Open it yourself, in the light and the dark theme and in a narrow window.</li>
                <li>A panel can do anything your account can on the computer. Read the code, or let only an agent you trust make one. See <PaperLink href="/docs/paperboard/security/">Security and trust</PaperLink>.</li>
                <li>Your agent's app asks before <PaperCode>import_panel</PaperCode> runs, unless you turned that off.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                To remove the panel, right-click it and choose <b>Remove Panel</b>.
            </PaperText>
        </PaperFlex>
    );
}
