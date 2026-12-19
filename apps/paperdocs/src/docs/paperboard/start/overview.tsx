import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PaperboardOverviewDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">What is Paperboard</PaperText>
            <PaperText preset="body" as="p">
                Paperboard is a desktop app that runs self-hosted programs, called panels, on computers you own.
                A panel is an app inside Paperboard, such as a game server manager or a terminal.
                One Paperboard window manages this computer and every other computer you pair it with.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="the-parts">The parts</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Part</th>
                        <th>What it is</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td>Paperboard</td>
                        <td>The desktop app for Windows, macOS and Linux. It shows every panel once, whichever of your computers it runs on.</td>
                    </tr>
                    <tr>
                        <td>Panel</td>
                        <td>An app that runs inside Paperboard. Every one of your computers has it, and what it runs on a computer keeps running whether or not a Paperboard window is open.</td>
                    </tr>
                    <tr>
                        <td>Panel Library</td>
                        <td>The list of panels you can add. Every panel in it is reviewed by the Paperboard team.</td>
                    </tr>
                    <tr>
                        <td>Paperboard server daemon</td>
                        <td>The program that runs panels on a computer. The desktop app has one built in for its own computer. On a computer you manage from somewhere else, such as a headless server, you run it on its own. Its file is called <PaperCode>papercrane</PaperCode>.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="the-window">The Paperboard window</PaperText>
            <PaperText preset="body" as="p">
                Paperboard opens on the launcher: an icon for each of your panels. Select one to open it, and the arrow in its bar to go back. Besides them there are:
            </PaperText>
            <PaperTextList>
                <li>The <b>+</b> after your panels, which opens the Panel Library.</li>
                <li><b>Home</b>, below the panels, with the widgets you put there. Scroll down, or select the row that shows at the bottom, to bring it up.</li>
                <li><b>Settings</b>, bottom right, for the app and your computers.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="one-computer-or-many">One computer or many</PaperText>
            <PaperText preset="body" as="p">
                With only the desktop app, Paperboard runs panels on the computer it is installed on.
                Its daemon listens on that computer only, until you pair another one.
            </PaperText>
            <PaperText preset="body" as="p">
                To add another computer, install the desktop app or the Paperboard server daemon on it and pair the two once.
                After that each computer shows what both of them run, and neither is in charge.
                See <PaperLink href="/docs/paperboard/pairing/">Pairing</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="first-party-panels">Panels from the Paperboard team</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Panel</th>
                        <th>What it does</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td>Game Server</td><td>Runs and manages dedicated servers for Minecraft, Terraria, Palworld, Team Fortress 2, Counter-Strike 2, Garry's Mod, Rust, Valheim and Factorio, with backups.</td></tr>
                    <tr><td>Terminal</td><td>A shell on the computer, with tabs.</td></tr>
                    <tr><td>Drive</td><td>The files on all of your computers in one place. See <PaperLink href="/docs/paperboard/drive/">Your files with Drive</PaperLink>.</td></tr>
                    <tr><td>Bot Creator</td><td>Creates and runs Discord, Telegram and Slack bots. See <PaperLink href="/docs/paperboard/bot-creator/">Make a bot with Bot Creator</PaperLink>.</td></tr>
                    <tr><td>Builder</td><td>Makes sites: a website, a dashboard or a panel, each with its own pages. See <PaperLink href="/docs/paperboard/builder/">Make a site with Builder</PaperLink>.</td></tr>
                    <tr><td>Blocks</td><td>Builds automations from blocks your panels offer. See <PaperLink href="/docs/paperboard/blocks/">Automate with Blocks</PaperLink>.</td></tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                To make a panel of your own, start with the <PaperLink href="/docs/developers/overview/">Developers</PaperLink> section.
            </PaperText>

            <PaperText preset="body" as="p">
                Next: <PaperLink href="/docs/paperboard/install/">install Paperboard</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
