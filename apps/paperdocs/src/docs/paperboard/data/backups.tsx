import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function BackupsDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Backups</PaperText>
            <PaperText preset="body" as="p">
                Panels back up their own files and settings to a location you choose: any of your computers, a USB drive or SD card, Google Drive, Dropbox, or an S3 bucket.
                A panel can make routine backups on a schedule it keeps itself, which it sets in the panel.
                Nothing pauses a panel while it is backed up or restored: its service keeps running.
                Only what changed since the last backup is copied, and every backup is still whole on its own. Backups are not encrypted.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="what-a-backup-holds">What a backup holds</PaperText>
            <PaperText preset="body" as="p">
                A backup belongs to one panel on one computer. It holds:
            </PaperText>
            <PaperTextList>
                <li>The files the panel's service names in its files folder, <PaperCode>files/&lt;panel id&gt;/</PaperCode> in the data directory. For Game Server, that is a server's worlds, settings, plugins and mods.</li>
                <li>A little data the panel hands over, such as its settings.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                It does not hold the panel's saved secrets, the panel's program, or shortcuts (symbolic links) inside its files.
                A panel can leave out parts of its own files, such as caches.
                Backups made before Beta 5 are listed and restored as before.
            </PaperText>
            <PaperText preset="body" as="p">
                Panels offer backups on their own pages. Game Server has a <b>Backups</b> page. A panel without one has no backups.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="locations">Backup locations</PaperText>
            <PaperText preset="body" as="p">
                Every computer you add is a location, and the locations you add are shared by all of your computers.
                They are in <b>Settings</b>, under <b>Backups</b>.
            </PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Location</th>
                        <th>Where backups go</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td>A computer</td>
                        <td><PaperCode>backups/panels/</PaperCode> in its data directory. This computer or any other you paired, listed under its name. There as long as the computer is paired.</td>
                    </tr>
                    <tr>
                        <td>Storage device</td>
                        <td>A hidden <PaperCode>.paperboard-ext/backups/</PaperCode> folder on a USB drive, SD card or second disk. Only the computer it was added on backs up to it; the others list it with that computer's name. It is known by an id Paperboard keeps on it, so it still works under another drive letter or mount folder.</td>
                    </tr>
                    <tr>
                        <td>Google Drive</td>
                        <td>A <b>Paperboard Backups</b> folder in your Drive. Paperboard can see only the files it made there, not your other files.</td>
                    </tr>
                    <tr>
                        <td>Dropbox</td>
                        <td>A <b>Paperboard Backups</b> folder in Paperboard's own folder under <b>Apps</b> in your Dropbox. Paperboard can't see your other files.</td>
                    </tr>
                    <tr>
                        <td>S3 bucket</td>
                        <td>A bucket on Amazon S3 or an S3-compatible server you run yourself, such as MinIO.</td>
                    </tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                A backup kept on the computer that made it is lost with that computer's drive. Choose another computer, a cloud drive or a bucket for a copy somewhere else.
            </PaperText>

            <PaperText preset="title" as="h3" id="add-a-location">Add a location</PaperText>
            <PaperTextList ordered>
                <li>In <b>Settings</b>, under <b>Backups</b>, select <b>Add Location</b>.</li>
                <li>For Google Drive or Dropbox, choose it and select <b>Sign In With Google</b> or <b>Sign In With Dropbox</b>. Finish signing in in your browser.</li>
                <li>For a USB drive or SD card, plug it into one of your computers, choose <b>Storage device</b>, pick it from the list and select <b>Add Device</b>. Every computer's drives are listed, each with its computer's name and free space.</li>
                <li>For a bucket, choose <b>S3 bucket</b> and fill in <b>Name</b>, <b>Server address</b>, <b>Region</b>, <b>Bucket name</b>, <b>Access key ID</b> and <b>Secret access key</b>. <b>Folder (optional)</b> keeps backups under a folder in the bucket. Turn on <b>Self-hosted server</b> for MinIO and other servers you run yourself. Select <b>Add Bucket</b>, and Paperboard tests the connection before saving it.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Sign-ins and the bucket's secret access key are kept in each of your computers' secret stores, which get them from each other over their own encrypted connection.
                Each location shows how much space its backups take and how much is free.
                You can add up to 16 locations.
            </PaperText>
            <PaperText preset="body" as="p">
                When a storage device isn't plugged in, its location says so. A routine backup that's due waits for it and runs once it's plugged in again; the panel says it's waiting, and it isn't counted as a failure. Paperboard won't eject a drive while a backup is being made on it.
                Each file is written all the way to the drive before it gets its name, and nothing is written when the drive isn't the one that was added, so pulling it out never leaves a broken backup or backups on the computer's own disk.
            </PaperText>
            <PaperText preset="body" as="p">
                <b>Reconnect</b> on a Google Drive or Dropbox location signs in again. <b>Remove</b> takes a location off every computer's list: panels using it stop making backups until you choose another location, and the backups already there are not deleted.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="make-a-backup">Make a backup</PaperText>
            <PaperText preset="body" as="p">
                In Game Server, open <b>Backups</b> and select <b>Back Up Now</b>.
                The first time, Paperboard asks <b>Where should Game Server backups go?</b>. Pick a location and select <b>Use this location</b>.
                The first choice is for every server on that computer. Give one a place of its own with <b>Change</b> next to <b>Kept in</b>. Backups already made stay where they are.
            </PaperText>
            <PaperText preset="body" as="p">
                The panel keeps running while it copies. It gets ready first, holding the work that would change the copy, so the copy is complete, and carries on once the copy is made.
                A running Minecraft server keeps going and pauses saving during the copy. A running Terraria server is saved, stopped for the copy, and started again.
                The description under <b>Routine Backups</b> says which applies to a server.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="routine-backups">Routine backups</PaperText>
            <PaperText preset="body" as="p">
                Routine backups are set in the panel, not in Paperboard. In Game Server, turn on <b>Routine Backups</b>. Then choose:
            </PaperText>
            <PaperTextList>
                <li><b>How Often</b>: every hour, 3 hours, 6 hours, 12 hours, every day, every 2 days, or every week. The default is every day.</li>
                <li><b>Keep</b>: how many routine backups to keep, from the newest 1 to the newest 30. The default is 7.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                The panel's own service makes them, so they happen with the Paperboard window closed, as long as the computer and its daemon are running.
                Older routine backups are deleted past the number you keep. Backups made with <b>Back Up Now</b> are never deleted for you.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="restore">Restore a backup</PaperText>
            <PaperTextList ordered>
                <li>In Game Server, open <b>Backups</b>. <b>Saved Backups</b> lists each backup with its date, its size, how much of it was new, and whether it was routine or made by hand.</li>
                <li>Select <b>Restore</b> on the backup.</li>
                <li>Read the warning and select <b>Restore</b>.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                The files the backup holds are replaced with the backup's, and the panel picks up from them. Anything saved since the backup was made is lost.
            </PaperText>
            <PaperText preset="body" as="p">
                Before it changes anything, the daemon downloads the backup and checks every file against the checksum recorded when it was made.
                It refuses a backup made by a newer version of the panel: update the panel first.
                It swaps the panel's files in one step, so a restore that fails leaves the old data as it was.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="lost-computer">Restore a computer's servers on another</PaperText>
            <PaperText preset="body" as="p">
                When a computer is off or gone, its servers can be brought back on any other computer that reaches their backups.
            </PaperText>
            <PaperTextList ordered>
                <li>In Game Server, select <b>Restore</b> on the unreachable server, or <b>New server</b>, then <b>From a Backup</b>.</li>
                <li>Pick the computer it runs on now, the server, and the backup.</li>
                <li>Select <b>Restore</b>. The game itself, if backups leave it out, is downloaded again.</li>
            </PaperTextList>
            <PaperTextList>
                <li>Passwords, such as a join password, are not in backups. Set them again.</li>
                <li>It is a new server: when the old computer comes back, both are there.</li>
                <li>A backup kept only on the lost computer can't be reached without it.</li>
                <li>Backups made before Beta 5 can only be restored to the server they were made from.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="the-files">The backup files</PaperText>
            <PaperText preset="body" as="p">
                A location has a folder for each panel and, in it, one for each thing it backs up. Each backup's files share a name, made from the date and time in UTC and six random hexadecimal characters:
            </PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>File</th>
                        <th>What it is</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td><PaperCode>20261104-135602-4f09ac.pbbackup</PaperCode></td>
                        <td>The archive: a gzip-compressed tar file, not encrypted, of the files that were new, under <PaperCode>files/</PaperCode>. One larger than 64 MiB goes on in <PaperCode>.2.pbbackup</PaperCode> and so on. A backup with nothing new has none.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>20261104-135602-4f09ac.pblist</PaperCode></td>
                        <td>The list: gzip-compressed JSON of every file in the backup, its checksum, and which backup's archive holds it, with the data the panel handed over.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>20261104-135602-4f09ac.json</PaperCode></td>
                        <td>The record: the panel id and version, the computer, when it was made, its size, and its label (<PaperCode>Routine backup</PaperCode> for routine ones).</td>
                    </tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                A backup made before Beta 5 is one archive with everything. Any tar tool opens an archive; join one in parts first, with <PaperCode>cat</PaperCode>, in order. To list it, or to take files out into a new folder without touching Paperboard, run these from the folder that holds it:
            </PaperText>
            <PaperCode block language="sh">
{`tar -tzf 20261104-135602-4f09ac.pbbackup
mkdir restored
tar -xzf 20261104-135602-4f09ac.pbbackup -C restored`}
            </PaperCode>
            <PaperText preset="body" as="p">
                The first command lists every file in the archive. The other two unpack it into a new folder named <PaperCode>restored</PaperCode>.
                Anyone who can read a backup can read everything in it, so keep its location as private as the computer.
            </PaperText>

            <PaperText preset="body" as="p">
                Next: <PaperLink href="/docs/paperboard/security/">what Paperboard protects, and what it trusts</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
