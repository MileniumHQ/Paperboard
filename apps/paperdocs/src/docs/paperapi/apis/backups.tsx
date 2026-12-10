import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function BackupsApiDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">backupApi</PaperText>
            <PaperText preset="body" as="p">
                backupApi makes, lists and restores backups of a panel's files, plus a little JSON the panel hands over.
                It works on a panel page, in a widget and in a service, except <PaperCode>chooseLocation</PaperCode>, which opens a window and works only on a panel page.
                The panel's service decides what a backup holds, and keeps running the whole time. Routine backups are the panel's own job.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCode block language="tsx">
{`import { backupApi } from "@mileniumhq/paperapi";

const PANEL_ID = "dev.example.weather";

const status = await backupApi.status(PANEL_ID);
if (!status.location) {
    const chosen = await backupApi.chooseLocation(PANEL_ID);
    if (chosen.status === "canceled") return;
}
const record = await backupApi.create(PANEL_ID, { label: "Before the city import" });`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="api">API</PaperText>
            <PaperCode block language="tsx">
{`backupApi.status(appId: string, options?: { target?: string }): Promise<BackupStatus>;
backupApi.chooseLocation(appId: string, options?: { target?: string }): Promise<ChooseBackupLocationResult>;
/** signal stops it while it runs */
backupApi.create(appId: string, options?: { target?: string; label?: string; signal?: AbortSignal }): Promise<BackupRecord>;
/** this computer's, newest first */
backupApi.list(appId: string, options?: { target?: string }): Promise<BackupRecord[]>;
/** from names a backup outside the target's own history, such as another computer's */
backupApi.restore(appId: string, backupId: string, options?: {
    target?: string;
    from?: { target?: string; locationId: string };
}): Promise<BackupRecord>;
backupApi.delete(appId: string, backupId: string, options?: { target?: string; locationId?: string }): Promise<void>;

/** every backup at every location, whichever computer made it; null is every panel's */
backupApi.everywhere(appId: string | null): Promise<BackupsAtLocation[]>;
/** one folder of what a backup holds; "" is the top */
backupApi.contents(appId: string, backupId: string, folder: string, options?: { target?: string; locationId?: string }): Promise<BackupFolder>;
/** copies a backup's files into a folder of the computer; resolves with their names there */
backupApi.copy(appId: string, backupId: string, to: BackupCopy, options?: { target?: string; locationId?: string }): Promise<string[]>;
/** backups were made or deleted, or go somewhere else; returns the unsubscribe */
backupApi.onChanged(appId: string | null, listener: () => void): () => void;

/** every backup, restore or copy running for the panel, of any target */
backupApi.progress(appId: string): Promise<BackupProgress[]>;
/** returns the unsubscribe; onLost hears why progress can't be heard, and null once it can again */
backupApi.onProgress(
    appId: string,
    listener: (change: BackupProgressChange) => void,
    options?: { onLost?: (why: string | null) => void },
): () => void;
/** 0 to 1; null when the step can't be measured */
backupProgressFraction(progress: BackupProgress): number | null;
/** "Compressing 42%", or "Getting ready…" */
backupProgressText(progress: BackupProgress): string;
isLocationAway(err: unknown): boolean;`}
            </PaperCode>
            <PaperCode block language="tsx">
{`interface BackupStatus {
    /** null until the person chooses where the target's backups go */
    location: BackupLocation | null;
    /** the backup or restore of this target running now; null when none is */
    progress: BackupProgress | null;
}

interface BackupLocation {
    id: string;
    /** "local" is the computer's own folder, "computer" another paired one's, "device" a storage device of one of them */
    kind: "local" | "computer" | "device" | "s3" | "gdrive" | "onedrive" | "dropbox";
    /** a computer's is its name */
    label: string;
    /** what kind of computer it is, for one that is a computer */
    icon?: ComputerIcon;
    /** where it is, for people: a folder, a bucket, an account */
    detail: string;
    /** false for computers, which are locations by being paired */
    removable: boolean;
    /** false where it can't be backed up to: another computer's storage device */
    usable: boolean;
}

type ChooseBackupLocationResult = { status: "chosen"; location: BackupLocation } | { status: "canceled" };

interface BackupRecord {
    /** 2 for a backup made before v0.5, which is one whole archive */
    format: 2 | 3;
    /** sorts by creation time */
    id: string;
    panelId: string;
    /** what of the panel it backs up, as the panel names it; null for the panel as a whole */
    target: string | null;
    /** ISO time */
    createdAt: string;
    /** bytes of all its files */
    size: number;
    /** its list of files' sha256, in hex */
    sha256: string;
    /** the panel version that made it */
    panelVersion: string | null;
    label: string | null;
    /** the folder of the computer that paths are in; null for the panel's files folder */
    root: string | null;
    /** the files and folders of that folder it holds; "" is all of it */
    paths: string[];
    /** paths under those that were left out, and that a restore leaves as they are */
    exclude: string[];
    /** bytes of the files it copied; the rest are in earlier backups' archives */
    added: number;
    /** the earlier backups whose archives hold the rest */
    needs: string[];
    /** the computer that made it; null for a backup made before v0.5 */
    computer: { id: string; name: string } | null;
    /** what it is a backup of, as beforeBackup named it */
    name: string | null;
}

interface BackupsAtLocation {
    location: BackupLocation;
    backups: BackupRecord[];
    /** why it couldn't be read; null when it could */
    error: string | null;
}

interface BackupFolder {
    record: BackupRecord;
    /** size and modified (ms) are null for a folder */
    entries: { name: string; kind: "file" | "folder"; size: number | null; modified: number | null }[];
    /** what beforeBackup handed over */
    data: unknown;
}

interface BackupCopy {
    /** a folder of the computer, as a whole path */
    into: string;
    /** the files and folders to copy; all of them when left out */
    paths?: string[];
    /** "archive" makes one .tar.gz; "files" when left out */
    as?: "files" | "archive";
    /** when a name is taken; "keep-both" when left out. A folder that is replaced keeps the files the backup doesn't have. */
    exists?: "replace" | "keep-both";
    /** what an archive is called, without its ending */
    name?: string;
}

interface BackupProgress {
    panelId: string;
    /** as in BackupRecord */
    target: string | null;
    kind: "create" | "restore" | "copy";
    step: "preparing" | "packing" | "resuming" | "saving" | "downloading" | "checking" | "unpacking" | "restoring";
    /** bytes done and expected in this step; null when it can't be measured */
    done: number | null;
    total: number | null;
}

/** progress is null once the backup or restore ends */
interface BackupProgressChange {
    panelId: string;
    target: string | null;
    progress: BackupProgress | null;
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="locations">Locations</PaperText>
            <PaperTextList>
                <li>A panel has no backup location until the person picks one. <PaperCode>chooseLocation</PaperCode> opens Paperboard's backup location window, where they pick any of their computers, a cloud drive or an S3 bucket.</li>
                <li>Pass a <PaperCode>target</PaperCode> to let each have a location of its own. The first choice is the panel's: a target with none of its own uses it.</li>
                <li>A location may hold several computers' backups. <PaperCode>list</PaperCode> gives this computer's; <PaperCode>everywhere</PaperCode> gives all of them, and each record says which computer made it. Another computer's storage device is left out of it. A location that can't be read says why in <PaperCode>error</PaperCode>: show it.</li>
                <li>A panel can't pick, add or read locations itself: those calls belong to Paperboard and are refused to panels.</li>
                <li>Making, listing, restoring and deleting backups fail until a location is chosen. Check <PaperCode>status().location</PaperCode> first, as the sample does.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="targets">Targets</PaperText>
            <PaperText preset="body" as="p">
                A target is the panel's own name for a part of its data with backups of its own, such as one game server among several.
                Leave <PaperCode>target</PaperCode> out for a backup of the panel as a whole. A target is a letter or digit, then letters, digits, <PaperCode>.</PaperCode>, <PaperCode>_</PaperCode> and <PaperCode>-</PaperCode>, at most 64 characters.
                Paperboard attaches no meaning to it: the panel's service hears it in every hook and decides which files it means. A target's backups are listed and restored apart from the panel's and from other targets'.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="making-and-restoring">Making and restoring</PaperText>
            <PaperText preset="body" as="p">
                Nothing stops the panel's service for a backup or restore. A backup runs in five steps, and the service takes part in the second and the fourth through its hooks:
            </PaperText>
            <PaperTextList>
                <li>A backup is started from anywhere: the panel's page, Blocks, or its service.</li>
                <li><PaperCode>beforeBackup</PaperCode> asks the service to stop what would write over the copy, and to name the files to keep.</li>
                <li>The files it names are copied as they are, without interrupting anything else.</li>
                <li><PaperCode>afterBackup</PaperCode> tells the service the copy is done, and it carries on.</li>
                <li>What the copy added is uploaded to the location.</li>
            </PaperTextList>
            <PaperTextList>
                <li>A backup holds the paths the service names in its <PaperLink href="/docs/paperapi/file/">files folder</PaperLink>, and the JSON it hands over. Secrets are never included.</li>
                <li>Only files that changed since the target's last backup are copied. Each backup is still whole: it lists every file and which backup's archive has it, and deleting one keeps the archives others need. After 50, or once much of them is unused, the files are copied afresh.</li>
                <li>A restore downloads what it needs, checks every file against the list, calls <PaperCode>beforeRestore</PaperCode>, replaces the paths with the backup's, and calls <PaperCode>afterRestore</PaperCode> with the JSON back. When that throws, the original files are put back and <PaperCode>afterRestore</PaperCode> is called again, to say so. Once it returns, the daemon never touches the files again. A restore that then can't be marked finished keeps the backup's files, and the panel shows a problem naming its journal: unless that file is deleted, the next start puts back the files from before the restore.</li>
                <li>Paperboard never touches a <PaperLink href="/docs/paperapi/config/">config</PaperLink> document. A panel that keeps its settings there hands them over as <PaperCode>data</PaperCode>, and writes them back in <PaperCode>afterRestore</PaperCode>.</li>
                <li>A panel whose service is not running, or has no <PaperCode>beforeBackup</PaperCode>, can't be backed up; one without <PaperCode>afterRestore</PaperCode> can't restore its backups.</li>
                <li>A backup made by a newer version of the panel than the one installed is refused, so old code never reads new data.</li>
                <li>The backups and restores of one panel run one after another: one for another target waits its turn. A second one for a target that already has one running is refused.</li>
                <li><PaperCode>label</PaperCode> is at most 100 characters.</li>
                <li>A backup started from inside one of the service's own calls or blocks just awaits <PaperCode>backupApi.create</PaperCode>: the service keeps running, so the call returns the record as any other.</li>
                <li>When the <PaperCode>signal</PaperCode> given to <PaperCode>create</PaperCode> aborts, the call rejects at once and the backup stops wherever it is. Nothing of it is kept, and <PaperCode>afterBackup</PaperCode> still runs, so the service carries on as it was. Hand it a block's <PaperCode>ctx.signal</PaperCode>, and Stop on a flow stops the backup.</li>
                <li>A restore takes no signal: it is never stopped halfway. It finishes, or puts every file back.</li>
                <li>The calls have no timeout. Show <PaperCode>onProgress</PaperCode> to say how far along a backup is, as the sample below does.</li>
                <li>Backups made before v0.5 list and restore as any other, but don't say which computer made them.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="hooks">Hooks</PaperText>
            <PaperText preset="body" as="p">
                The hooks are options of <PaperLink href="/docs/paperapi/service/">definePanelService</PaperLink>. Each hears the <PaperCode>target</PaperCode> (null for the panel as a whole).
            </PaperText>
            <PaperCode block language="tsx">
{`interface BackupContents {
    /** files and folders in the panel's files folder, "/" between names; "" is all of it.
     * None may repeat or hold another. May be empty when data is all there is to keep. */
    paths: string[];
    /** paths strictly under one of paths to leave out, none inside another; a restore leaves them as they are */
    exclude?: string[];
    /** file names left out wherever they are, such as a lock a running program holds */
    skip?: string[];
    /** JSON the panel gets back in afterRestore */
    data?: unknown;
    /** what it is a backup of, for people; at most 100 characters */
    name?: string;
    /** a folder of the computer, as a whole path, that paths are in instead of the files folder */
    root?: string;
}

definePanelService({
    contract,
    calls,
    beforeBackup: async (ctx, { target }) => {
        await saveEverything();
        return { paths: ["stations"], data: await config.get(PANEL_ID) };
    },
    afterBackup: async (ctx, copied) => {
        // copied.ok is false when the copy failed, with copied.error: carry on either way
        resumeWriting();
    },
    afterRestore: async (ctx, ended) => {
        if (!ended.ok) return resumeWriting();
        await config.set(ended.data, PANEL_ID);
        await reloadFromFiles();
    },
});`}
            </PaperCode>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Hook</th>
                        <th>Must do</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td><PaperCode>beforeBackup</PaperCode></td>
                        <td>Required for the panel to be backed up. Stop what would write over the copy (a game server saves and stops saving), then return the <PaperCode>BackupContents</PaperCode>. Throwing refuses the backup: undo what you began first.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>afterBackup</PaperCode></td>
                        <td>Optional. The copy is done or failed, with <PaperCode>{"{ target, ok, error? }"}</PaperCode>: carry on (turn saving back on, start again). The upload happens after it resolves, and throwing fails the backup.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>beforeRestore</PaperCode></td>
                        <td>Optional. Stop what uses the files, with <PaperCode>{"{ target, backup }"}</PaperCode>. When they go somewhere other than where they were backed up from, return <PaperCode>{"{ paths }"}</PaperCode>, the new path by the backup's own. Throwing refuses the restore: undo what you began first.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>afterRestore</PaperCode></td>
                        <td>Required for the panel to restore. On <PaperCode>{"{ ok: true, data }"}</PaperCode> the files are the backup's: apply <PaperCode>data</PaperCode>, pick up from the files, and resume. When it throws, the original files are put back and it is called again with <PaperCode>{"{ ok: false, error }"}</PaperCode>, where the files are as they were: resume.</td>
                    </tr>
                </tbody>
            </PaperTable>
            <PaperTextList>
                <li><PaperCode>paths</PaperCode> and <PaperCode>exclude</PaperCode> each name at most 64 paths, and the record that lists them may not grow past 8 KiB. Name a few larger folders over many files.</li>
                <li><PaperCode>paths</PaperCode> may not repeat, and none may be inside another. Each <PaperCode>exclude</PaperCode> entry may not be <PaperCode>""</PaperCode>, must be strictly under one of the <PaperCode>paths</PaperCode>, and may not be inside another <PaperCode>exclude</PaperCode> entry.</li>
                <li>A restore of <PaperCode>""</PaperCode> swaps the storage's top-level entries one by one, so an excluded folder never moves.</li>
                <li>A backup must hold something: <PaperCode>paths</PaperCode> or <PaperCode>data</PaperCode>.</li>
                <li>Links inside a folder are left out.</li>
                <li>A backup with a <PaperCode>root</PaperCode> is never restored over it: put its files back with <PaperCode>copy</PaperCode>.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="another-computers">Another computer's backups</PaperText>
            <PaperText preset="body" as="p">
                When a computer is lost, its backups can be put back on another one that reaches their location. Find them with <PaperCode>everywhere</PaperCode>, read what they hand over with <PaperCode>contents</PaperCode>, and restore one <PaperCode>from</PaperCode> its location into a target of this computer.
            </PaperText>
            <PaperCode block language="tsx">
{`const [found] = (await backupApi.everywhere(PANEL_ID)).filter(({ backups }) => backups.length > 0);
const record = found.backups[0];
const from = { target: record.target ?? undefined, locationId: found.location.id };
const { data } = await backupApi.contents(PANEL_ID, record.id, "", from);
// beforeRestore hears the new target, and answers where its files go
await backupApi.restore(PANEL_ID, record.id, { target: "new-station", from });`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="progress">Progress</PaperText>
            <PaperText preset="body" as="p">
                A backup goes through <PaperCode>preparing</PaperCode> (<PaperCode>beforeBackup</PaperCode>), <PaperCode>packing</PaperCode>, <PaperCode>resuming</PaperCode> (<PaperCode>afterBackup</PaperCode>) and <PaperCode>saving</PaperCode>.
                A restore goes through <PaperCode>downloading</PaperCode>, <PaperCode>checking</PaperCode>, <PaperCode>unpacking</PaperCode>, <PaperCode>preparing</PaperCode>, <PaperCode>restoring</PaperCode> and <PaperCode>resuming</PaperCode> (<PaperCode>afterRestore</PaperCode>, which runs while it is shown).
                A copy goes through the steps of a restore that it needs.
                Packing, saving and downloading count bytes. The others have <PaperCode>done</PaperCode> and <PaperCode>total</PaperCode> set to <PaperCode>null</PaperCode>.
            </PaperText>
            <PaperCode block language="tsx">
{`const [progress, setProgress] = createSignal<BackupProgress | null>(null);
const [lost, setLost] = createSignal<string | null>(null);
onCleanup(backupApi.onProgress(PANEL_ID, (change) => setProgress(change.progress), {
    onLost: (why) => {
        setLost(why);
        // a backup that ended while it was lost is read again
        if (why === null) void backupApi.status(PANEL_ID).then((now) => setProgress(now.progress));
    },
}));

<Show when={lost()}>
    {(why) => <PaperError title="Couldn't follow backups" error={\`\${why()}. Paperboard keeps trying.\`} />}
</Show>
<PaperButton disabled={progress() !== null}>
    {progress() ? backupProgressText(progress()!) : "Back Up Now"}
</PaperButton>`}
            </PaperCode>
            <PaperTextList>
                <li>A new step arrives at once. Byte counts arrive at most every 250 ms.</li>
                <li>The panel keeps running, so Paperboard shows nothing over the page: a panel that wants to say a backup is running reads <PaperCode>status().progress</PaperCode> and listens, as above. <PaperCode>onProgress</PaperCode> hears every target of the panel; <PaperCode>status</PaperCode> reads one.</li>
                <li>A page opened in the middle of a backup, including one the panel's own service started, can read <PaperCode>status().progress</PaperCode> and listen for the rest.</li>
                <li>Progress arrives over the page's connection to the computer. When it can't connect, or drops, <PaperCode>onLost</PaperCode> hears why and Paperboard keeps trying; it hears <PaperCode>null</PaperCode> once progress can be heard again. While it lasts, say so in place with a <PaperLink href="/docs/paperui/papererror/">PaperError</PaperLink>, beside what it would update. When it ends, read the status again: a step or an end sent meanwhile is not sent again.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="routine-backups">Routine backups</PaperText>
            <PaperText preset="body" as="p">
                Paperboard has no schedule for backups. A panel that offers routine ones keeps its own schedule, in its config, and runs it from its service: a timer that calls <PaperCode>backupApi.create</PaperCode>, then prunes the panel's routine backups with <PaperCode>list</PaperCode> and <PaperCode>delete</PaperCode>.
                The panel marks which backups are routine itself, such as with a label of its own, and never prunes the ones a person made.
                Because the service runs with Paperboard closed on a server, so do they.
            </PaperText>
            <PaperText preset="body" as="p">
                A backup whose location isn't there right now, such as a storage device that isn't plugged in, fails with <PaperCode>UNAVAILABLE</PaperCode>; <PaperCode>isLocationAway(err)</PaperCode> says so.
                That isn't a failure: say so quietly, keep the backup due, and try again when a device is plugged in. Listen with <PaperCode>createDeviceApi().onChanged</PaperCode> only while a backup waits: devices are looked at only while something listens.
            </PaperText>
            <PaperCode block language="tsx">
{`const ROUTINE = "Routine backup";

async function runRoutineBackup(keep: number) {
    try {
        await backupApi.create(PANEL_ID, { label: ROUTINE });
    } catch (err) {
        // the drive isn't plugged in: still due, tried again once createDeviceApi().onChanged fires
        if (isLocationAway(err)) return;
        throw err;
    }
    const routine = (await backupApi.list(PANEL_ID)).filter((b) => b.label === ROUTINE);
    // newest first: the ones past keep are the oldest
    for (const old of routine.slice(keep)) await backupApi.delete(PANEL_ID, old.id);
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="errors">Errors</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Error</th>
                        <th>Code</th>
                        <th>Cause</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td><PaperCode>No backup location chosen for this panel</PaperCode></td><td><PaperCode>CONFLICT</PaperCode></td><td><PaperCode>create</PaperCode>, <PaperCode>list</PaperCode> or <PaperCode>restore</PaperCode> before a location is chosen.</td></tr>
                    <tr><td><PaperCode>The panel's service is not running, so it can't be backed up</PaperCode>, <PaperCode>This panel's service has no beforeBackup, so it can't be backed up</PaperCode></td><td><PaperCode>CONFLICT</PaperCode></td><td>There is no service to ask, or it takes no part in backups.</td></tr>
                    <tr><td><PaperCode>A backup is being made for this target</PaperCode>, <PaperCode>... is being restored ...</PaperCode></td><td><PaperCode>CONFLICT</PaperCode></td><td>One is already running for the same target (or, with no target, for the panel).</td></tr>
                    <tr><td><PaperCode>This panel's service has no afterRestore, so it can't restore its backups</PaperCode></td><td><PaperCode>CONFLICT</PaperCode></td><td>A restore for a service that couldn't pick up from the files.</td></tr>
                    <tr><td><PaperCode>This backup was made by version &lt;a&gt; of the panel; &lt;b&gt; is installed. Update the panel first</PaperCode></td><td><PaperCode>CONFLICT</PaperCode></td><td>A restore of a newer panel's backup.</td></tr>
                    <tr><td><PaperCode>&lt;drive&gt; isn't plugged in</PaperCode></td><td><PaperCode>UNAVAILABLE</PaperCode></td><td>The location is a storage device that isn't plugged into its computer, so nothing was written. One pulled out during a backup fails with the system's error instead. <PaperCode>isLocationAway</PaperCode> is true for it.</td></tr>
                    <tr><td><PaperCode>&lt;drive&gt; is &lt;computer&gt;'s, so only &lt;computer&gt; backs up to it</PaperCode></td><td><PaperCode>CONFLICT</PaperCode></td><td>A storage device is used only by one computer: the one it was added on, or the one it was used on since.</td></tr>
                    <tr><td><PaperCode>Backup &lt;id&gt; is not at its backup location</PaperCode></td><td><PaperCode>NOT_FOUND</PaperCode></td><td>A wrong id, or a backup at another location.</td></tr>
                    <tr><td><PaperCode>The panel's beforeBackup answered something that is not a backup's contents</PaperCode></td><td><PaperCode>INTERNAL</PaperCode></td><td>The service named paths that are wrong: outside its folder, inside one another, or none and no data.</td></tr>
                    <tr><td><PaperCode>The backup's copy of &lt;file&gt; is damaged</PaperCode></td><td><PaperCode>INTERNAL</PaperCode></td><td>An archive was changed or damaged. Nothing was restored.</td></tr>
                    <tr><td><PaperCode>This backup is of a folder outside the panel's storage, so its files are copied where they are wanted instead</PaperCode></td><td><PaperCode>CONFLICT</PaperCode></td><td>A restore of a backup with a <PaperCode>root</PaperCode>.</td></tr>
                    <tr><td><PaperCode>The panel could not pick up from the restored files, so they were put back</PaperCode></td><td><PaperCode>INTERNAL</PaperCode></td><td><PaperCode>afterRestore</PaperCode> threw on a restore that went through.</td></tr>
                    <tr><td><PaperCode>label must be at most 100 characters</PaperCode></td><td><PaperCode>INVALID_PARAMS</PaperCode></td><td>A long label.</td></tr>
                    <tr><td><PaperCode>A backup target is a short id: letters, digits, '.', '_' and '-'</PaperCode></td><td>No code</td><td>A target outside the rule. Thrown before anything is sent.</td></tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                A <PaperCode>beforeBackup</PaperCode> or <PaperCode>beforeRestore</PaperCode> that throws refuses the call with its message.{" "}
                <PaperCode>chooseLocation</PaperCode> rejects with a <PaperCode>BackupLocationError</PaperCode> whose <PaperCode>code</PaperCode> is <PaperCode>unavailable</PaperCode> (<PaperCode>Choosing a backup location needs a panel shown in Paperboard</PaperCode>, or <PaperCode>A widget cannot choose a backup location; open its panel instead</PaperCode>), <PaperCode>busy</PaperCode> (<PaperCode>The backup location window is already open</PaperCode>) or <PaperCode>failed</PaperCode>.
            </PaperText>
        </PaperFlex>
    );
}
