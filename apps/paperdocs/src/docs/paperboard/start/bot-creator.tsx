import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function BotCreatorDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Make a bot with Bot Creator</PaperText>
            <PaperText preset="body" as="p">
                Bot Creator runs Discord, Telegram and Slack bots on your computers.
                You decide what a bot does in Blocks, so add both from the Panel Library.
                A bot does nothing without Blocks on its computer.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="make-a-bot">Make a bot</PaperText>
            <PaperTextList ordered>
                <li>Select <b>New bot</b> and pick Discord, Telegram or Slack.</li>
                <li>Follow the steps to get the bot's token. Buttons in them open the pages you need.</li>
                <li>Paste the token. With several computers, pick the one it <b>Runs on</b>.</li>
                <li>Select <b>Add bot</b>. The bot comes online.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="tokens">Where the token comes from</PaperText>
            <PaperTextList>
                <li><b>Discord</b>: make an application in the Discord Developer Portal. On its <b>Bot</b> page, select <b>Reset Token</b> and copy it. Turn on the <b>Server Members</b> and <b>Message Content</b> intents there too.</li>
                <li><b>Telegram</b>: send <PaperCode>/newbot</PaperCode> to BotFather, give the bot a name and a username, and copy the token BotFather answers with.</li>
                <li><b>Slack</b>: Bot Creator opens Slack with the app filled in. Make an app-level token with the <PaperCode>connections:write</PaperCode> scope, install the app to your workspace, and copy its <b>Bot User OAuth Token</b>. Slack bots need both tokens.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Paperboard keeps tokens with its other secrets, not in the bot's files.
                To give a bot a new token, select <b>Replace token</b> in its <b>⋮</b> menu.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="what-it-does">Decide what it does</PaperText>
            <PaperText preset="body" as="p">
                Each bot has its own blocks in Blocks, in Bot Creator's section of the Library. Pick the bot in the menu at the top of the section.
                Build flows that reply to messages, answer commands and buttons, and work with your other panels.
                See <PaperLink href="/docs/paperboard/blocks/">Automate with Blocks</PaperLink>.
            </PaperText>
            <PaperText preset="body" as="p">
                A bot's pages hold the rest:
            </PaperText>
            <PaperTextList>
                <li><b>Overview</b>: whether the bot is online, and its recent messages.</li>
                <li><b>Commands</b>: the bot's commands. Create one, then build a flow on its trigger to answer it. On Slack, add each command in Slack too.</li>
                <li><b>Servers</b> and <b>Invite</b>, for a Discord bot: the servers it is in, with their channels, roles and members, and a link to add it to another.</li>
                <li><b>Configuration</b>: the bot's tokens, and <b>Delete Bot</b>.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                The switch on a bot's card turns it on and off. A bot that is on runs while Paperboard does.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="delete">Delete a bot</PaperText>
            <PaperText preset="body" as="p">
                Deleting a bot takes it offline and deletes its token and its blocks. A Discord or Telegram bot's commands are removed from the platform too; a Slack app keeps its commands in Slack.
                Flows in Blocks that use its blocks stay, but stop working.
                If the platform refuses to remove the commands, such as for a token that was reset, <b>Delete anyway</b> removes the bot here and leaves its commands there.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="limits">Limits</PaperText>
            <PaperTextList>
                <li>Each computer runs up to 50 bots.</li>
                <li>A bot can be added only once on a computer. Adding its token again is refused.</li>
            </PaperTextList>

            <PaperText preset="body" as="p">
                Next: <PaperLink href="/docs/paperboard/server-daemon/">run panels on another computer</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
