import { PaperCode, PaperFlex, PaperLink, PaperText, PaperTextList } from "@mileniumhq/paperui";

export default function PairingDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Pairing</PaperText>
            <PaperText preset="body" as="p">
                Two paired computers can open each other's panels and files. You pair them once, with a code.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="pair">Pair two computers</PaperText>
            <PaperTextList ordered>
                <li>On one computer, open <b>Settings</b>, then <b>Computers</b>, and select <b>Show Code</b>. Without the desktop app, run <PaperCode>papercrane pair</PaperCode> instead.</li>
                <li>On the other, select <b>Add Computer</b>, pick the first computer, and enter the code.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Both computers have to be on and able to reach each other, such as on the same network, with Paperboard up to date. A code waits for 10 minutes in the app, and works once.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="network">Your network</PaperText>
            <PaperText preset="body" as="p">
                The app listens on your network only while it has a computer added or a code showing, and asks before it does. Your firewall may ask too.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="code">The code</PaperText>
            <PaperText preset="body" as="p">
                The code is never sent. Each computer proves that it knows it, so someone between the two can't pair with either. See <PaperLink href="/docs/paperboard/security/">Security and trust</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="remove">Remove a computer</PaperText>
            <PaperText preset="body" as="p">
                In <b>Computers</b>, select <b>Remove</b>, the trash, beside it. Neither computer reaches the other from then on. One that is off is told when it's back, for up to 7 days.
            </PaperText>
        </PaperFlex>
    );
}
