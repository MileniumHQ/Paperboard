import {
    PaperFlex,
    PaperLink,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PanelsDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Add and manage panels</PaperText>
            <PaperText preset="body" as="p">
                Add panels from the Panel Library. A panel you add is on every one of your computers, and Paperboard keeps it up to date for you.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="install-a-panel">Add a panel</PaperText>
            <PaperTextList ordered>
                <li>Select the <b>+</b> after your panels to open the Panel Library.</li>
                <li>Select a panel to open its page. The page lists its publisher, size and version.</li>
                <li>Select <b>Add</b>.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                The panel appears among your panels, and your other computers get it as soon as they're on.
                A panel you already have shows <b>Open</b> instead of <b>Add</b>, and an <b>Added</b> mark on its card.
            </PaperText>
            <PaperText preset="body" as="p">
                Each computer downloads the panel itself and checks it before installing: the file must match its checksum and carry the Paperboard release signature.
                A panel that fails either check is not installed, and if an install fails partway, the computer puts the previous version back.
                When a computer can't get a panel, Paperboard says why under your panels and keeps trying.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="disable-a-panel">Disable a panel on a computer</PaperText>
            <PaperText preset="body" as="p">
                A small server may not need to run every panel. Right-click the panel and choose <b>Disable On</b>, then the computer. With one computer, choose <b>Disable Panel</b>.
                The panel and everything it runs there stop, and its settings and files stay. Its icon is greyed out where it's disabled, and opening it offers to enable it again.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="updates">Keep panels up to date</PaperText>
            <PaperText preset="body" as="p">
                Paperboard updates installed panels on every computer when it opens, and when you select <b>Update everything now</b> in <b>Settings</b>, under <b>Updates</b>.
                There is no update button for a single panel.
                A panel page in the Panel Library shows <b>Latest</b> next to your installed version when a newer one is out.
            </PaperText>
            <PaperText preset="body" as="p">
                Some panels use packages, such as a Java runtime for a Minecraft server.
                When a package needs an update while a panel is using it, the top bar shows <b>1 update is waiting</b>.
                Select it to see which panel is using the package, then <b>Stop and update</b>. The panel stops what it runs, the update installs, and the panel starts it again.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="restart-a-panel">Restart a panel</PaperText>
            <PaperText preset="body" as="p">
                Right-click the panel and choose <b>Restart Panel</b>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="uninstall-a-panel">Remove a panel</PaperText>
            <PaperTextList ordered>
                <li>Right-click the panel and choose <b>Remove Panel</b>.</li>
                <li>Leave <b>Delete its data from every computer too</b> off to keep its data, or turn it on to delete it. With one computer it reads <b>Delete its settings and files too</b>.</li>
                <li>Select <b>Remove</b>.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                The panel goes from every computer, with the packages only it used, such as a Java runtime. A computer that's off removes it when it's back. Its settings, files and saved credentials stay, and adding the panel again picks them up.
                With the checkbox on, Paperboard also deletes the panel's settings, files, saved credentials and routine backups on every computer it can reach. This cannot be undone.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="home-widgets">Put widgets on Home</PaperText>
            <PaperText preset="body" as="p">
                Home shows widgets from all of your computers on one page.
                Paperboard has its own widgets (Clock, CPU, Memory, Disk, Network, Uptime, Panels, Computers and Flag), and panels add more.
            </PaperText>
            <PaperTextList ordered>
                <li>Open <b>Home</b>.</li>
                <li>Select <b>Add widgets</b>. Once Home has widgets, select <b>Edit Home</b> instead.</li>
                <li>Choose where the widget comes from: <b>Paperboard</b>, or one of your panels.</li>
                <li>Drag a widget onto Home, or click it to add it.</li>
                <li>Select <b>Done</b>.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                To remove a widget, choose <b>Remove from Home</b> on it.
                A widget can be moved with the arrow keys and removed with Delete.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="microphone-camera-screen">Microphone, camera and screen</PaperText>
            <PaperText preset="body" as="p">
                The first time a panel asks for your microphone, camera or screen, Paperboard asks you and remembers the answer for that panel.
                Change it later in <b>Settings</b>, under <b>Panel permissions</b>.
            </PaperText>
            <PaperText preset="body" as="p">
                Panels are not sandboxed. A panel can do anything the account running Paperboard can do on its computer.
                See <PaperLink href="/docs/paperboard/security/">Security and trust</PaperLink>.
            </PaperText>

            <PaperText preset="body" as="p">
                Next: <PaperLink href="/docs/paperboard/blocks/">automate your panels with Blocks</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
