import {
    PaperFlex,
    PaperLink,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function DriveDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Your files with Drive</PaperText>
            <PaperText preset="body" as="p">
                Drive shows the files on all of your computers in one window.
                Add it from the Panel Library, and every one of your computers gets it.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="sidebar">The sidebar</PaperText>
            <PaperTextList>
                <li><b>Drive</b> comes first: a folder for your files on the computer. With several computers, each has its own, under the computer's name.</li>
                <li><b>Recents</b>, <b>Starred</b>, <b>Photos</b> and <b>Trash</b> gather files from every computer.</li>
                <li><b>Drives</b> lists the USB drives and SD cards plugged into your computers. Select <b>Eject</b> before you unplug one.</li>
                <li><b>Folders</b> lists the folders you linked. Drag them into the order you want, and right-click one and select <b>Change Icon</b> to give it another icon. Every computer shows the same.</li>
                <li><b>Backups</b> lists the folders you back up, and the backups your panels made.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                A computer that is off shows <b>Not connected</b>, and its files come back when it does.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="link-a-folder">Link a folder</PaperText>
            <PaperTextList ordered>
                <li>Under <b>Folders</b>, select <b>Link a folder</b>.</li>
                <li>Open the computer and the folder, such as Pictures or Documents.</li>
                <li>Select <b>Link</b>.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                The folder's files show in Drive where they are. Nothing is copied or moved.
                To take a folder out of Drive, right-click it in the sidebar and select <b>Unlink</b>. Its files stay on the computer.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="sync-a-folder">Sync a folder</PaperText>
            <PaperText preset="body" as="p">
                A synced folder is the same on two or more of your computers, also while Paperboard is closed.
            </PaperText>
            <PaperTextList ordered>
                <li>When you link a folder, turn on <b>Sync with a folder on another computer</b>. For one that's linked already, right-click it in the sidebar and select <b>Sync…</b></li>
                <li>Open the other computer and the folder to sync with. The folder button makes a new one there with the same name.</li>
                <li>Select <b>Sync</b>.</li>
            </PaperTextList>
            <PaperTextList>
                <li>The files of both folders are put together. From then on, what you add, change, rename or delete in one happens in the other.</li>
                <li>What's deleted by syncing goes to the <b>Trash</b> of the other folder. A file that's changed is replaced.</li>
                <li>If a file is changed on two computers before they sync, the latest change keeps the name. The other one stays next to it, with its computer's name, such as <b>notes (Laptop).txt</b>.</li>
                <li>A computer that's off catches up when it's back.</li>
                <li>Links and unfinished downloads aren't synced.</li>
                <li>Close a program before you open its files on another computer. A game world or a database that's open in two places ends up with two versions.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                To stop, right-click the folder and select <b>Stop Syncing</b>. Each computer keeps its files.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="upload-and-download">Upload and download</PaperText>
            <PaperTextList>
                <li>Drag files onto Drive, or select <b>Upload</b>, to add them to the folder you're in. A file whose name is taken there gets a number after its name, such as <b>photo 2.jpg</b>.</li>
                <li>Right-click a file and select <b>Download</b>. Several files, or a folder, download as one zip.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Uploads and copies show their progress under the files of the place they go to, with <b>Cancel</b>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="copy-and-move">Copy and move</PaperText>
            <PaperText preset="body" as="p">
                Drag files onto a folder or onto a place in the sidebar.
                On the same disk of the same computer, they move. Anywhere else, such as another computer, they are copied.
                Cut, copy and paste work too, from one computer to another.
            </PaperText>
            <PaperText preset="body" as="p">
                When something with the same name is already there, Drive asks.{" "}
                <b>Keep Both</b> adds a number after the new one's name, and <b>Replace</b> replaces the one that's there.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="trash-and-undo">Trash and Undo</PaperText>
            <PaperText preset="body" as="p">
                What you delete goes to the <b>Trash</b>, and waits there for 30 days.
                In the Trash, right-click it and select <b>Put Back</b> to return it where it was, or <b>Delete Immediately</b> to delete it for good. <b>Empty Trash</b> deletes everything in it.
            </PaperText>
            <PaperText preset="body" as="p">
                Press Ctrl+Z (⌘Z on a Mac) to take back what you last did: a rename, a new folder, a move, a copy or a delete.
                A delete also offers <b>Undo</b> on its message.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="find-files">Find files</PaperText>
            <PaperTextList>
                <li>Select the search button, or press Ctrl+F (⌘F on a Mac), and type a name. Choose <b>Everywhere</b> to search every computer's drives and folders, or the folder you're in.</li>
                <li><b>Recents</b> has what you opened or added lately, and <b>Starred</b> what you starred.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                In search, Recents and Starred, the list view's <b>Where</b> column says which computer and folder each file is in.
                Right-click a file and select <b>Show in Folder</b> to open the folder it's in.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="photos">Photos</PaperText>
            <PaperText preset="body" as="p">
                <b>Photos</b> shows the photos in Drive, on your disks and in the folders you linked, from every computer.
                It shows JPEG, PNG, WebP and HEIC photos.{" "}
                <b>Library</b> has them by the day they were taken, and <b>Collections</b> groups them.
            </PaperText>
            <PaperTextList>
                <li>Select a photo to open it. The arrow keys show the one before or after, and on a phone, so does a swipe.</li>
                <li>With photos from more than one year, the calendar button goes to a year.</li>
                <li>Select <b>Select</b> to choose several photos, then add them to an album, download them or move them to the trash. With a mouse, you can also select the circle on a photo.</li>
                <li>Right-click a photo and select <b>Show in Folder</b> to open the folder it's in. On a phone, hold your finger on it instead.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="collections">Collections</PaperText>
            <PaperTextList>
                <li><b>Recent Days</b>, <b>Trips</b> and <b>Places</b> are made from when and where your photos were taken.</li>
                <li><b>Albums</b> are yours to make: choose photos and select <b>Add to Album…</b>. An album can hold photos from several computers, and they stay in their folders.</li>
                <li><b>Media Types</b> has selfies, portraits, panoramas and screenshots.</li>
                <li><b>More</b> has your starred and recently added photos, duplicates and the <b>Trash</b>. In <b>Duplicates</b>, <b>Select Extras</b> chooses every copy but one, so you can move them to the trash. With People & Pets on, it also has receipts, documents, handwriting, illustrations, QR codes and maps.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h3" id="search-photos">Search</PaperText>
            <PaperText preset="body" as="p">
                Select the search button, or press Ctrl+F (⌘F on a Mac), and type a place, a date such as “June 2024” or “last summer”, an album, a camera or a file name.
                With People & Pets on, you can also name a person or pet, or describe what's in the photo, all at once: “Mia beach last summer”.
            </PaperText>

            <PaperText preset="subheader" as="h3" id="people-and-pets">People & Pets</PaperText>
            <PaperText preset="body" as="p">
                Under <b>People & Pets</b> in Collections, select <b>Turn On</b>.
                Each computer with photos downloads 649 MB and looks through its photos, which can take hours.
                Everything stays on your computers.
            </PaperText>
            <PaperTextList>
                <li>Open a person or pet and select <b>Add Name</b>. Names are shared between your computers.</li>
                <li>Give a second group the same name to join them.</li>
                <li>If a photo isn't of them, right-click it and select <b>This Isn't Mia</b>, with their name.</li>
                <li>Right-click a person or pet to rename, <b>Remove Name</b> or <b>Hide</b> them. Hidden ones are in <b>Hidden People and Pets…</b>, in the menu at the top of Collections.</li>
                <li>To get the space back, open that menu and select <b>Turn Off Recognition…</b> This deletes the faces and the names, and keeps your photos.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="back-up-a-folder">Back up a folder</PaperText>
            <PaperText preset="body" as="p">
                Right-click a folder and select <b>Back Up…</b> to back it up on a schedule, to another computer or the cloud.{" "}
                <b>Earlier Versions…</b> then shows the folder as it was, so you can bring back what you need.
                The places backups can go are in <PaperLink href="/docs/paperboard/backups/#locations">Backups</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="scripts">Use Drive from an agent or a script</PaperText>
            <PaperText preset="body" as="p">
                An <PaperLink href="/docs/paperboard/ai-agents/">AI agent</PaperLink> or a <PaperLink href="/docs/paperboard/scripts/">script</PaperLink> can read, write, copy, move, zip and delete files on any of your computers, and restore a file or folder from a backup.
                It can also manage the trash and backup schedules, link folders and eject disks. A script can act when a disk is plugged in or a folder's files change.
            </PaperText>

            <PaperText preset="body" as="p">
                Next: <PaperLink href="/docs/paperboard/browser/">use Paperboard in a browser</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
