import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function ConnectionDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Connection and identity</PaperText>
            <PaperText preset="body" as="p">
                How PaperAPI finds the daemon, which panel it speaks for, and what a failed call looks like.
                Panel pages, widget pages and services connect on their own, so most panels never call anything here except <PaperCode>getPanelId</PaperCode> or <PaperCode>requirePanelId</PaperCode>.
                Reach for <PaperCode>initPaperApi</PaperCode> only in a script the daemon did not start.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCode block language="tsx">
{`import { getPanelId, requirePanelId, grantedComputerId } from "@mileniumhq/paperapi";

// "dev.example.weather" on its own page, widget page or service
const panelId = requirePanelId(getPanelId());

// "local" for the computer this window runs on, or a paired computer's id
const computerId = grantedComputerId();`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="identity">How identity is found</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Context</th>
                        <th>Source</th>
                        <th>Credential</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td>Panel page, widget page</td>
                        <td><PaperCode>window.__PAPERBOARD_CRANE</PaperCode>, injected by the host into the <PaperCode>head</PaperCode> of every HTML file it serves for the panel: <PaperCode>{"{ port, token, scoped, computerId, panelId, thisComputer }"}</PaperCode>.</td>
                        <td>A token scoped to the panel, for the computer the app runs on, which relays to the paired ones. <PaperCode>thisComputer</PaperCode> is that computer's id among them.</td>
                    </tr>
                    <tr>
                        <td>Service started by the daemon</td>
                        <td>The environment, read once on first use: <PaperCode>PAPERBOARD_PANEL_ID</PaperCode>, <PaperCode>PAPERCRANE_PANEL_TOKEN</PaperCode>, <PaperCode>PAPERCRANE_PORT</PaperCode>, and <PaperCode>PAPERBOARD_COMPUTER_ID</PaperCode>, the computer it runs on. The daemon also sets <PaperCode>PAPERBOARD_DIR</PaperCode> and removes the host's <PaperCode>PAPERCRANE_TOKEN</PaperCode>.</td>
                        <td>A token scoped to the panel, for the computer it runs on, which relays to the paired ones. A service never authenticates as the host.</td>
                    </tr>
                    <tr>
                        <td>Any other Node or Bun script</td>
                        <td>The options passed to <PaperCode>initPaperApi</PaperCode>. With none, the file <PaperCode>$PAPERBOARD_DIR/local/crane.json</PaperCode> (default <PaperCode>~/.paperboard/local/crane.json</PaperCode>), for the <PaperCode>"local"</PaperCode> computer only.</td>
                        <td>Whatever the options or the file hold. <PaperCode>crane.json</PaperCode> holds the host's own token, so it is only sent once the listener proves it holds the same token, the way <PaperLink href="/docs/paperapi/cli/#connecting">the CLI</PaperLink> does.</td>
                    </tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                A service does not read <PaperCode>crane.json</PaperCode>: a process with <PaperCode>PAPERBOARD_PANEL_ID</PaperCode> set but no usable port or panel token fails to connect, naming what is missing. A page URL is never read as identity: only the injection counts.
            </PaperText>
            <PaperText preset="body" as="p">
                In the browser, Paperboard serves a panel's HTML only at the addresses it opens itself: the panel page and the widget page. Switch views inside one page instead of linking or framing another HTML file.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="api">API</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Function</th>
                        <th>Signature</th>
                        <th>What it does</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td><PaperCode>getPanelId</PaperCode></td>
                        <td><PaperCode>() =&gt; string</PaperCode></td>
                        <td>The panel id of this page or service. Returns <PaperCode>""</PaperCode> when there is none, such as a page the host did not serve. Pass it through <PaperCode>requirePanelId</PaperCode> to fail loudly instead.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>grantedComputerId</PaperCode></td>
                        <td><PaperCode>() =&gt; string</PaperCode></td>
                        <td>The computer this page was served for: <PaperCode>"local"</PaperCode> or a paired computer's id. A service gets <PaperCode>"local"</PaperCode>. On a page without the injection it throws <PaperCode>Paperboard computer identity was not injected; initialize an explicit transport</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>thisComputerId</PaperCode></td>
                        <td><PaperCode>() =&gt; string | undefined</PaperCode></td>
                        <td>The id every paired computer knows the one this page or service is connected to by. <PaperCode>undefined</PaperCode> until it is known: a page without <PaperCode>thisComputer</PaperCode> learns it from <PaperCode>computersApi.list()</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>isPanelId</PaperCode></td>
                        <td><PaperCode>(value: unknown) =&gt; value is string</PaperCode></td>
                        <td>True for a valid, unreserved panel id. See <PaperLink href="/docs/paperapi/manifest/">the manifest</PaperLink> for the rule.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>requirePanelId</PaperCode></td>
                        <td><PaperCode>(value: unknown) =&gt; string</PaperCode></td>
                        <td>Returns the value when it is a valid panel id. Otherwise throws <PaperCode>Invalid panel id: use a lowercase identifier (letters, digits, dots, hyphens, underscores), at most 128 characters; library, settings, landing, app-settings, crane_version, default and shell-* are reserved</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>panelAssetUrl</PaperCode></td>
                        <td><PaperCode>(panelId: string, subpath?: string) =&gt; string</PaperCode></td>
                        <td>The address of a file another panel serves on the same computer, such as its icon. Returns <PaperCode>panel://&lt;computerId&gt;.&lt;panelId&gt;/&lt;subpath&gt;</PaperCode>, or <PaperCode>/_panel/&lt;computerId&gt;/&lt;panelId&gt;/&lt;subpath&gt;</PaperCode> on the app's own address in a browser. Throws like <PaperCode>requirePanelId</PaperCode> and <PaperCode>grantedComputerId</PaperCode>.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>initPaperApi</PaperCode></td>
                        <td><PaperCode>(opts?: InitOptions) =&gt; Promise&lt;void&gt;</PaperCode></td>
                        <td>Creates the transport for <PaperCode>opts.computerId</PaperCode> (default: <PaperCode>grantedComputerId()</PaperCode>) and resolves once it is connected and authenticated. A second call for the same computer reuses the first transport: options passed to it are ignored, with the console warning <PaperCode>[paperapi] initPaperApi called after bootstrap; transport options ignored</PaperCode>.</td>
                    </tr>
                </tbody>
            </PaperTable>
            <PaperCode block language="tsx">
{`interface InitOptions {
    port?: number;
    token?: string;
    panelId?: string;
    /** "local" or a paired computer's id */
    computerId?: string;
    /** Node and Bun only: read this handshake file instead of $PAPERBOARD_DIR/local/crane.json */
    craneJsonPath?: string;
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="transport">Transport</PaperText>
            <PaperTextList>
                <li>One WebSocket per computer, to <PaperCode>ws://127.0.0.1:&lt;port&gt;</PaperCode>. A paired computer is reached through the local daemon (<PaperLink href="/docs/paperapi/computers/">Computers</PaperLink>).</li>
                <li>Opening the socket times out after 10 seconds with <PaperCode>PaperCrane connection timed out</PaperCode>.</li>
                <li>A call stops waiting after 30 seconds unless its API says otherwise, and rejects with a message that says the computer didn&apos;t answer in time. What it asked may still happen. Downloads, installs, uninstalls, backups and restores have no timeout.</li>
                <li>At most 1000 calls wait for an answer at once. The next one throws <PaperCode>PaperCrane transport has 1000 outstanding calls (cap 1000); refusing to queue '&lt;method&gt;'</PaperCode>.</li>
                <li>A dropped socket reconnects with a backoff from 400 milliseconds up to 5 seconds. Registered blocks, event subscriptions and process and terminal attachments are restored after it reconnects.</li>
                <li>When the tunnel to a paired computer closes, the transport reports itself disconnected with the reason and reopens the tunnel the same way, restoring the same subscriptions and attachments through it. A failed attempt is logged to the console. Calls still waiting when it closes reject: what they asked may still happen once the computer is back, so read the state again then rather than repeating the change.</li>
                <li>Every frame carries the credential and the protocol version, exported as <PaperCode>PROTOCOL_VERSION</PaperCode> (2).</li>
                <li>The protocol is exported from <PaperCode>@mileniumhq/paperapi/protocol</PaperCode>: each method's params and answer types (<PaperCode>RPC</PaperCode>, <PaperCode>readParams</PaperCode>) and each event's payload type (<PaperCode>RpcEventPayloads</PaperCode>). The daemon checks incoming params through <PaperCode>readParams</PaperCode>; a panel doesn't need the protocol directly because the SDK's APIs speak it.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="errors">Errors</PaperText>
            <PaperText preset="body" as="p">
                A refused call rejects with an <PaperCode>Error</PaperCode> whose <PaperCode>message</PaperCode> is the daemon's sentence and whose <PaperCode>code</PaperCode> names the kind of failure.
                Show the message to the person using the panel: the daemon writes it for them.
            </PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th><PaperCode>err.code</PaperCode></th>
                        <th>When</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td><PaperCode>AUTH_REQUIRED</PaperCode></td><td>The credential is missing, wrong or revoked.</td></tr>
                    <tr><td><PaperCode>BAD_PROTOCOL</PaperCode></td><td>The SDK and the daemon speak different protocol versions.</td></tr>
                    <tr><td><PaperCode>NOT_FOUND</PaperCode></td><td>The method or thing named does not exist, such as <PaperCode>Unknown action: system:nope</PaperCode> or an unclaimed port.</td></tr>
                    <tr><td><PaperCode>INVALID_PARAMS</PaperCode></td><td>An argument breaks a rule: a bad name, a value over a limit, a bad path. The message names the field and ends with the method, such as <PaperCode>Parameter "id" exceeds 128 characters (in term:create)</PaperCode>.</td></tr>
                    <tr><td><PaperCode>FORBIDDEN</PaperCode></td><td>The credential may not do this, such as calling a host-only method.</td></tr>
                    <tr><td><PaperCode>CONFLICT</PaperCode></td><td>The state does not allow it now: a port is taken, no backup location is chosen, a block is already registered by another connection.</td></tr>
                    <tr><td><PaperCode>DISABLED</PaperCode></td><td>The panel whose service was called is disabled on that computer.</td></tr>
                    <tr><td><PaperCode>INTERNAL</PaperCode></td><td>Anything else the daemon reports, including refused file paths.</td></tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                Errors raised by the SDK itself before a call is sent, such as an invalid panel id or a timeout, carry no <PaperCode>code</PaperCode>.
            </PaperText>
            <PaperCode block language="tsx">
{`import { portApi } from "@mileniumhq/paperapi";

try {
    await portApi.claim("dev.example.weather", { name: "web", label: "Weather", protocol: "tcp", preferred: 8080 });
} catch (err) {
    // CONFLICT: Weather can't use port 8080: Minecraft has it.
    console.error((err as { code?: string }).code, (err as Error).message);
    throw err;
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="readiness">Readiness</PaperText>
            <PaperText preset="body" as="p">
                The shell keeps a panel or widget frame covered until the page answers its start-up check, and PaperAPI answers it for you.
                When the frame loads, the shell posts <PaperCode>paperboard:initialize</PaperCode>. PaperAPI then, in order:
            </PaperText>
            <PaperTextList ordered>
                <li>Connects, and reads the service's internal <PaperCode>panel-state</PaperCode> value when the manifest names a service. The service answers once it is ready.</li>
                <li>On a widget page, mounts the widget the shell asked for.</li>
                <li>Reads the state into every <PaperLink href="/docs/paperapi/bridge/#readiness">state mirror</PaperLink> on the page: one for each panel a client was made for.</li>
                <li>Waits for fonts and images to paint, for at most 4 seconds.</li>
                <li>Posts <PaperCode>paperboard:ready</PaperCode>, or <PaperCode>paperboard:failed</PaperCode> with the error message, which the shell shows.</li>
                <li>On a page that is not a widget, tells the computer serving it that the page is open, on the page's own connection, and again after each reconnect. The panel's service hears the count (<PaperLink href="/docs/paperapi/service/">onPagesChanged</PaperLink>).</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                The same message tells the page whether Paperboard is in <PaperLink href="/docs/paperui/utilities/#mobile-mode">mobile mode</PaperLink> (<PaperCode>mobile</PaperCode>). PaperAPI writes it as <PaperCode>data-paper-mobile</PaperCode> on the page's root, and again whenever the shell posts <PaperCode>paperboard:mobile</PaperCode> (<PaperCode>MOBILE_MODE_MESSAGE</PaperCode>) with the frame's generation. The shell has already stamped the same value on the document before it loaded.
            </PaperText>
            <PaperText preset="body" as="p">
                It also says how the page looks (<PaperCode>look</PaperCode>, a <PaperCode>FrameLook</PaperCode>): the theme chosen in Paperboard's settings, and whether animations and blur are off. PaperAPI writes them as <PaperCode>data-paperui-theme</PaperCode> (removed when the theme follows the system), <PaperCode>data-paperui-motion</PaperCode> and <PaperCode>data-paperui-blur</PaperCode> on the page's root, and again whenever the shell posts <PaperCode>paperboard:look</PaperCode> (<PaperCode>FRAME_LOOK_MESSAGE</PaperCode>) with the frame's generation. Every host does this, so a panel in a browser tab matches the shell as it does in the desktop window.
            </PaperText>
            <PaperText preset="body" as="p">
                A panel page that has not answered after 25 seconds says it is still connecting, and one that has not answered after two minutes is shown as failed with <PaperCode>The panel did not finish connecting to its service.</PaperCode> A page that never imports PaperAPI never answers. A page that can't be served, such as one whose file is missing or whose computer can't be reached, is shown as failed at once, with the reason. The internal block ids are exported as <PaperCode>STATE_VALUE</PaperCode> (<PaperCode>panel-state</PaperCode>), <PaperCode>STATE_EVENT</PaperCode> (<PaperCode>panel-state-changed</PaperCode>) and <PaperCode>WIDGET_CHOICES_COMMAND</PaperCode> (<PaperCode>widget-choices</PaperCode>).
            </PaperText>

            <PaperText preset="body" as="p">
                Next: <PaperLink href="/docs/paperapi/permissions/">what a panel credential may do</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
