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
                <li><b>Folders</b> lists the folders you linked.</li>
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
                <b>Photos</b> shows the photos in Drive, on your disks and in the folders you linked, from every computer, by the day they were taken.
                It shows JPEG, PNG, WebP and HEIC photos.
            </PaperText>
            <PaperTextList>
                <li>Select a photo to open it. The arrow keys show the one before or after, and on a phone, so does a swipe.</li>
                <li>With photos from more than one year, the calendar button goes to a year.</li>
                <li>Select <b>Select</b> to choose several photos, then add them to an album, download them or move them to the trash. With a mouse, you can also select the circle on a photo.</li>
                <li>To find photos by what's in them, select the search button and <b>Turn On</b>, then describe one, like “dog on a beach”. Each computer with photos downloads 493 MB and looks through them first, which can take hours, and you can search the ones it's done with meanwhile. To get the space back, select <b>Search options</b>, then <b>Turn Off Search by Description…</b></li>
                <li>To make an album, choose photos and select <b>Add to Album…</b>. An album can hold photos from several computers, and they stay in their folders.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Right-click a photo and select <b>Show in Folder</b> to open the folder it's in. On a phone, hold your finger on it instead.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="back-up-a-folder">Back up a folder</PaperText>
            <PaperText preset="body" as="p">
                Right-click a folder and select <b>Back Up…</b> to back it up on a schedule, to another computer or the cloud.{" "}
                <b>Earlier Versions…</b> then shows the folder as it was, so you can bring back what you need.
                The places backups can go are in <PaperLink href="/docs/paperboard/backups/#locations">Backups</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="blocks">Use Drive in Blocks</PaperText>
            <PaperText preset="body" as="p">
                Drive has its own section in Blocks. A flow can read, write, copy, move, zip and delete files, copy files from another computer's Drive, and restore a file or folder from a backup.
                It can also manage the trash and backup schedules, link folders, eject disks, and run when a disk is plugged in.
                See <PaperLink href="/docs/paperboard/blocks/">Automate with Blocks</PaperLink>.
            </PaperText>

            <PaperText preset="body" as="p">
                Next: <PaperLink href="/docs/paperboard/bot-creator/">make a bot with Bot Creator</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
