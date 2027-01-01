import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function AndroidDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Paperboard on Android</PaperText>
            <PaperText preset="body" as="p">
                Paperboard for Android runs panels on your phone or tablet, and shows them in the app.
                It is the same Paperboard as on a computer: the phone is a computer of its own, so <PaperLink href="/docs/paperboard/connect/">connecting</PaperLink> it to your others puts its panels beside theirs.
            </PaperText>
            <PaperText preset="body" as="p">
                Paperboard for Android is new, and there is no release yet: it is not on the Downloads page, and it has no way to update itself.
                For now it is built from the source code, in <PaperCode>apps/android</PaperCode> of the Paperboard repository.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="requirements">What you need</PaperText>
            <PaperTextList>
                <li>Android 11 or newer.</li>
                <li>A phone with an ARM64 processor, which almost every phone has. It has only been tried on a Samsung Galaxy S21 with Android 15. A build for x86_64 exists, and has never run on a device.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="what-it-runs">What it runs</PaperText>
            <PaperText preset="body" as="p">
                The app comes with the page Paperboard shows, the server daemon, and the Drive, Game Server and Terminal panels.
                It starts the daemon when you open it, and shows Paperboard in its own window.
                Links to other sites open in your browser.
            </PaperText>
            <PaperText preset="body" as="p">
                The app has no Java in it. The Java that a game server needs downloads when a panel asks for it, as it does on a <PaperLink href="/docs/paperboard/panels/">computer</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="first-start">The first start</PaperText>
            <PaperText preset="body" as="p">
                Paperboard asks for a few things when you first open it. Each is asked once, and you can say no to any of them.
            </PaperText>
            <PaperTextList>
                <li><b>Notifications</b>, on Android 13 and newer. Paperboard shows a notification while it runs, and Android shows none until you allow it.</li>
                <li><b>Allow access to manage all files</b>. Drive then shows and manages the files on the phone. Without it, Drive and a new terminal have a folder of the app's own.</li>
                <li><b>Battery optimization</b>. Turn it off for Paperboard so Android doesn't put it to sleep while a server runs.</li>
                <li><b>Disable child process restrictions</b>, on Android 12 and newer. Android can close what Paperboard starts while you are in other apps. Paperboard opens <b>Developer options</b> for you, where this switch is. If your phone doesn't have it, servers can still run, but Android may close them.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="running-in-the-background">Running in the background</PaperText>
            <PaperText preset="body" as="p">
                While Paperboard runs, a notification says <b>Paperboard is running</b>. Servers and terminals stay on when you leave the app, and while the screen is off.
                To keep the phone reachable, Paperboard also keeps the processor and the Wi-Fi awake, which uses battery.
            </PaperText>
            <PaperText preset="body" as="p">
                Back never quits the app: it closes a popup, or goes up a place, and then leaves the app with everything still running.
                To stop everything, choose <b>Quit</b> in the notification. Quitting stops the panels on the phone, and a game server saves its world first. Panels on your other computers keep running.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="differences">What's different</PaperText>
            <PaperTextList>
                <li>The server daemon doesn't update itself here, since it is a part of the app, and the app has no way to update yet. Panels and packages such as Java update as on a computer.</li>
                <li>Everything Paperboard keeps is in the app's own storage, not a <PaperCode>.paperboard</PaperCode> folder. Android removes it when you uninstall the app, so <PaperLink href="/docs/paperboard/backups/">back up</PaperLink> what you want to keep.</li>
                <li>The phone shows under the name you gave it in Android's settings, and with a phone or tablet icon.</li>
                <li>Paperboard's window is a view of Android's, so the phone's own keyboard, file picker and Back button work in it.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="problems">When it doesn't start</PaperText>
            <PaperText preset="body" as="p">
                If the server daemon can't run, the window says <b>Paperboard couldn't start</b>, followed by the last lines of the log.
                The whole log is <PaperCode>logs/papercrane.log</PaperCode> in the app's data.
                If it ends again and again within a minute, Paperboard stops starting it.
            </PaperText>
        </PaperFlex>
    );
}
