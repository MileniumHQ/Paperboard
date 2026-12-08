import { PaperCode, PaperFlex, PaperLink, PaperText, PaperTextList } from "@mileniumhq/paperui";

export default function PairingDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Pairing</PaperText>
            <PaperText preset="body" as="p">
                Paired computers can use each other as you can: their panels, files and programs. You pair them once, with a code.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="pair">Pair two computers</PaperText>
            <PaperTextList ordered>
                <li>On one computer, open <b>Settings</b>, then <b>Computers</b>, and select <b>Show Code</b>. Without the desktop app, run <PaperCode>papercrane pair</PaperCode> instead.</li>
                <li>On the other, select <b>Add Computer</b>, pick the first computer, and enter the code.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Both computers have to be on and able to reach each other, such as on the same network, with Paperboard up to date. A code waits for 10 minutes in the app, and works once.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="home">Home</PaperText>
            <PaperText preset="body" as="p">
                Home is the same on every paired computer: arrange it on one, and the others show it too. The computer where you enter the code takes the Home of the one showing it, and keeps its own only if that one has none.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="more">More than two</PaperText>
            <PaperText preset="body" as="p">
                All of your computers pair with each other. Add a third to any one of them, and the others have it too. If the computer you add has others of its own, you see them first, and they're added with it. One that's off pairs when it's back on.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="network">Your network</PaperText>
            <PaperText preset="body" as="p">
                The app listens on your network only while it has a computer added or a code showing, and asks before it does.
                Windows Firewall asks too. On Linux, firewalld and ufw block it without asking: open TCP port <PaperCode>45464</PaperCode> as shown in <PaperLink href="/docs/paperboard/server-daemon/#network">What the network needs</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="code">The code</PaperText>
            <PaperText preset="body" as="p">
                The code is never sent. Each computer proves that it knows it, so someone between the two can't pair with either. See <PaperLink href="/docs/paperboard/security/">Security and trust</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="remove">Remove a computer</PaperText>
            <PaperText preset="body" as="p">
                In <b>Computers</b>, select <b>Remove</b>, the trash, beside it. It leaves all of your computers. One that's off hears it when it's back on, and until then it and the removed computer can still reach each other.
            </PaperText>
        </PaperFlex>
    );
}
