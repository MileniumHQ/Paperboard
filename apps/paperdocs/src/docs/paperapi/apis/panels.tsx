import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function PanelsApiDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">panelsApi</PaperText>
            <PaperText preset="body" as="p">
                panelsApi lists the panels installed on a computer and the panels the registry offers, and restarts or uninstalls the calling panel.
                It works on a panel page, in a widget and in a service.
                Installing panels, and acting on any panel but the caller, belong to Paperboard itself.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCode block language="tsx">
{`import { panelsApi } from "@mileniumhq/paperapi";

const installed = await panelsApi.list();
const hasTerminal = installed.some((panel) => panel.id === "dev.paperboard.terminal");

// after the settings page changes how the service starts
await panelsApi.restartService("dev.example.weather");`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="api">API</PaperText>
            <PaperCode block language="tsx">
{`panelsApi.list(scope?: string): Promise<PanelItem[]>;
panelsApi.listInstalled(scope?: string): Promise<InstalledPanels>;
/** returns the unsubscribe */
panelsApi.onChanged(listener: () => void, scope?: string): () => void;
panelsApi.registry(scope?: string): Promise<PanelItem[]>;
/** false when the panel declares no service */
panelsApi.restartService(panelId: string, scope?: string): Promise<boolean>;
panelsApi.uninstall(panelId: string, scope?: string, options?: { deleteData?: boolean }): Promise<{ packagesWarning?: string }>;
/** Paperboard only */
panelsApi.setEnabled(panelId: string, enabled: boolean, scope?: string, options?: { stop?: boolean }): Promise<{ held?: string[] }>;
/** every panel the computer's registry publishes, by id */
panelsApi.published(scope?: string): Promise<Record<string, RegistryPanelRecord>>;
/** Paperboard only: resolves with the installed panel's manifest */
panelsApi.install(panelId: string, scope?: string, options?: { onProgress?: (progress: PanelInstallProgress) => void }): Promise<PanelItem>;

interface InstalledPanels {
    panels: PanelItem[];
    invalid: { id: string; error: string }[];
    missing: { id: string; error: string }[];
}

interface PanelInstallProgress {
    stage: "starting" | "checking" | "stopping" | "downloading" | "verifying" | "extracting" | "completed" | "error";
    /** of the download, while stage is "downloading" */
    percent: number;
    bytesLoaded?: number;
    bytesTotal?: number;
}`}
            </PaperCode>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Call</th>
                        <th>Who may call it</th>
                        <th>Behavior</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td><PaperCode>list</PaperCode></td>
                        <td>Any panel</td>
                        <td>Every installed panel on the computer, from its own manifest. A panel whose manifest the daemon refuses is left out; run <PaperLink href="/docs/paperapi/cli/#doctor">paperapi doctor</PaperLink> to see why.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>listInstalled</PaperCode></td>
                        <td>Any panel</td>
                        <td>The same panels as <PaperCode>list</PaperCode>, plus <PaperCode>invalid</PaperCode>: each installed panel the daemon refuses, as <PaperCode>{"{ id, error }"}</PaperCode>, where <PaperCode>id</PaperCode> is its folder name and <PaperCode>error</PaperCode> says what is wrong with its manifest, and <PaperCode>missing</PaperCode>: each panel Paperboard has that the computer couldn't get yet, the same way. Paperboard says both on its launcher. A panel with <PaperCode>disabled</PaperCode> isn't run on that computer. A panel whose service failed to start, or exited without being asked, carries <PaperCode>serviceError</PaperCode>: the reason, from the last lines it wrote to stderr when it gave one. It goes once the service is ready again. Paperboard shows it when the panel's page can't load.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>onChanged</PaperCode></td>
                        <td>Any panel</td>
                        <td>Hears that the computer's panels, or how their services are, may have changed, and that its connection came back, when they may have.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>published</PaperCode></td>
                        <td>Any panel</td>
                        <td>Every panel the registry publishes, by id, as the registry records it. Rejects when the registry can't be read.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>registry</PaperCode></td>
                        <td>Any panel</td>
                        <td>Every panel the registry offers, merged with the installed ones. An installed panel keeps its own name, version and manifest, and gains <PaperCode>latestVersion</PaperCode>. Installed panels the registry doesn't list come after. Rejects when either list can't be read.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>restartService</PaperCode></td>
                        <td>The panel itself</td>
                        <td>Stops the service, starts it again and waits for it to report ready, for at most 60 seconds. Processes and terminals the panel started keep running.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>uninstall</PaperCode></td>
                        <td>The panel itself</td>
                        <td>Stops the service and every process the panel owns, removes its code and revokes its credentials, there and on every paired computer. Its config, files, secrets and port claims stay, unless <PaperCode>deleteData</PaperCode> is <PaperCode>true</PaperCode>. The call has no timeout, and rejects when the panel couldn't be uninstalled. When the panel is gone but packages only it used could not be removed (they stay on disk), it resolves with <PaperCode>packagesWarning</PaperCode>, naming each package and why; show it to the person who asked.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>install</PaperCode></td>
                        <td>Paperboard only</td>
                        <td>Installs or updates a panel from the registry, reporting its download to <PaperCode>onProgress</PaperCode>. Every paired computer then gets the panel too, as soon as it is on. A panel's call is refused.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>setEnabled</PaperCode></td>
                        <td>Paperboard only</td>
                        <td>Runs the panel on that computer, or doesn't: its service and processes stop, and its code and data stay. Disabling one that runs something does nothing and answers with those processes as <PaperCode>held</PaperCode>, unless <PaperCode>stop</PaperCode> is true. A call to a disabled panel's service rejects with the code <PaperCode>DISABLED</PaperCode>.</td>
                    </tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h3" id="panel-item">PanelItem</PaperText>
            <PaperCode block language="tsx">
{`interface PanelItem {
    id: string;
    name: string;
    /** the installed version when installed, else the registry's */
    version?: string;
    description?: string;
    publisher?: string;
    /** the manifest's icon path */
    icon?: string;
    /** registry only: where the icon and the archive are served */
    iconUrl?: string;
    downloadUrl?: string;
    /** registry only */
    latestVersion?: string;
    archiveBytes?: number;
    store?: StoreListing;
    /** registry only: the release date, formatted for display */
    updatedAt?: string;
    isInstalled?: boolean;
    installedVersion?: string;
    /** "dev" for a panel linked with paperapi link */
    installSource?: "dev";
    isLinked?: boolean;
    /** from the installed manifest, already validated */
    widgets?: WidgetDeclaration[];
    service?: string;
    /** installed only: its computer doesn't run it */
    disabled?: boolean;
    /** installed only: why the service last failed or exited unasked, until it is ready again */
    serviceError?: string;
}`}
            </PaperCode>
            <PaperText preset="body" as="p">
                In <PaperCode>registry</PaperCode>, a field the registry does not give is absent, never filled in. <PaperCode>archiveBytes</PaperCode> is the size of the newest release in bytes.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="library-link">Panel Library links</PaperText>
            <PaperText preset="body" as="p">
                A panel that needs another panel sends the person to that panel's page in the Panel Library, where they can add it.
                Link to <PaperCode>paperboard://library/&lt;panel id&gt;</PaperCode>, or call <PaperCode>openLibrary(panelId)</PaperCode>.
            </PaperText>
            <PaperCode block language="tsx">
{`import { PaperButton, PaperEmptyState } from "@mileniumhq/paperui";

<PaperEmptyState icon="widgets" title="Weather needs Blocks" description="Get Blocks from the Panel Library.">
    <PaperButton variant="primary" href="paperboard://library/dev.paperboard.blocks">Get Blocks</PaperButton>
</PaperEmptyState>`}
            </PaperCode>
            <PaperTextList>
                <li>The link works on a panel's page: importing PaperAPI catches the click, and the shell opens the Panel Library over the panel. The frame never goes to the address.</li>
                <li>Only the panel on screen opens it. A widget's link, or <PaperCode>openLibrary</PaperCode> outside a panel's page, throws.</li>
                <li>A link that isn't a panel id is left alone. A panel id the registry doesn't list opens the Panel Library on its list.</li>
                <li>Pair it with <PaperCode>list</PaperCode> and <PaperCode>onChanged</PaperCode> to hide the link once the panel is there.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="registry">Registry</PaperText>
            <PaperTextList>
                <li>The registry is the one the computer's daemon installs from: <PaperCode>https://origami.ariapis.com</PaperCode> unless its Panel store endpoint is changed in Settings, under Endpoints. <PaperCode>registryUrl(scope?)</PaperCode> resolves with it.</li>
                <li><PaperCode>registry</PaperCode> fetches <PaperCode>/panels/index.json</PaperCode> from the document or service that calls it, not the daemon: the code needs internet access.</li>
                <li>The fetch gives up after 10 seconds and refuses an index over 1 MB. <PaperCode>fetchRegistryIndex(timeoutMs?, maxBytes?, scope?)</PaperCode> and <PaperCode>fetchRegistryJson(url, timeoutMs?, maxBytes?)</PaperCode> do the same fetch. The merge with what is installed is Paperboard's own, in <PaperCode>@mileniumhq/paperapi/internal</PaperCode>, which panels don't import.</li>
                <li>A failure to reach the registry, or an answer that can't be read, is said in the language Paperboard shows. The errors below give the English.</li>
            </PaperTextList>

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
                    <tr><td><PaperCode>panel:install is host-only</PaperCode></td><td><PaperCode>FORBIDDEN</PaperCode></td><td>A panel called <PaperCode>install</PaperCode>.</td></tr>
                    <tr><td><PaperCode>Install refused for "&lt;id&gt;": the registry does not list "&lt;id&gt;"</PaperCode></td><td>No code</td><td><PaperCode>install</PaperCode> looks the panel up in the registry before it asks the daemon, so an unlisted id fails here first.</td></tr>
                    <tr><td><PaperCode>Restart failed: Panel &lt;id&gt; is not installed</PaperCode></td><td><PaperCode>INTERNAL</PaperCode></td><td><PaperCode>restartService</PaperCode> for a panel that isn't there.</td></tr>
                    <tr><td><PaperCode>Couldn't reach Paperboard's registry. Check the internet connection and try again.</PaperCode></td><td>No code</td><td>The fetch failed. Its own error is the <PaperCode>cause</PaperCode>.</td></tr>
                    <tr><td><PaperCode>Paperboard's registry didn't answer in time. Check the internet connection and try again.</PaperCode></td><td>No code</td><td>The answer took more than 10 seconds.</td></tr>
                    <tr><td><PaperCode>Paperboard's registry answered with something that can't be read. This network may have a sign-in page to get past first.</PaperCode></td><td>No code</td><td>The answer isn't JSON.</td></tr>
                    <tr><td><PaperCode>Registry returned HTTP &lt;status&gt;</PaperCode></td><td>No code</td><td>The registry answered with an error.</td></tr>
                    <tr><td><PaperCode>Registry index exceeds 1048576 bytes; refusing to parse</PaperCode></td><td>No code</td><td>The index is over the cap.</td></tr>
                </tbody>
            </PaperTable>
        </PaperFlex>
    );
}
