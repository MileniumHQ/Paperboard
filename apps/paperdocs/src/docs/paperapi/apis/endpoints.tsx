import { PaperCode, PaperFlex, PaperLink, PaperTable, PaperText, PaperTextList } from "@mileniumhq/paperui";

export default function EndpointsApiDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">endpointsApi</PaperText>
            <PaperText preset="body" as="p">
                endpointsApi gives a panel the base URL of each online service it talks to.
                The panel declares them under <PaperCode>endpoints</PaperCode> in its <PaperLink href="/docs/paperapi/manifest/">manifest</PaperLink>, and people can point any of them somewhere else in Settings, under Endpoints, such as a mirror or a server they host.
                It works on a panel page, in a widget and in a service.
                A panel with an online service declares its base URL here instead of keeping it in its code.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCode block language="json">
{`"endpoints": {
    "forecast": { "name": "Open-Meteo", "url": "https://api.open-meteo.com/v1" }
}`}
            </PaperCode>
            <PaperCode block language="tsx">
{`import { endpointsApi } from "@mileniumhq/paperapi";

const PANEL_ID = "dev.example.weather";

async function forecast(lat: number, lon: number) {
    const base = await endpointsApi.get("forecast", PANEL_ID);
    const response = await fetch(\`\${base}/forecast?latitude=\${lat}&longitude=\${lon}\`);
    if (!response.ok) throw new Error(\`The forecast couldn't be loaded (\${response.status})\`);
    return response.json();
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="api">API</PaperText>
            <PaperCode block language="tsx">
{`/** the URL the endpoint uses now, with no trailing slash */
endpointsApi.get(id: string, panelId: string): Promise<string>;
/** Paperboard only: every endpoint on the computer, Paperboard's first */
endpointsApi.list(): Promise<EndpointOwner[]>;
/** Paperboard only: changes one, or puts the manifest's back with null */
endpointsApi.set(owner: string, id: string, url: string | null): Promise<string>;`}
            </PaperCode>
            <PaperTextList>
                <li>Ask each time a request needs the URL, rather than keeping it: a change in Settings counts from the next call, with no restart.</li>
                <li>An id the manifest doesn't declare rejects with <PaperCode>"&lt;panel&gt;" declares no endpoint "&lt;id&gt;"</PaperCode>. There is no fallback URL.</li>
                <li>A change is kept on the computer it was made on, like the panel's other settings.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="manifest">In the manifest</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Value</th>
                        <th>Rule</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td>id</td><td>Lowercase letters, digits and <PaperCode>-</PaperCode>, up to 32, starting with a letter or digit.</td></tr>
                    <tr><td><PaperCode>name</PaperCode></td><td>What Settings calls it, up to 48 characters. Name the service, such as <PaperCode>Modrinth</PaperCode>.</td></tr>
                    <tr><td><PaperCode>url</PaperCode></td><td>An <PaperCode>https://</PaperCode> URL ending at its path (<PaperCode>http://</PaperCode> only on this computer: <PaperCode>localhost</PaperCode>, <PaperCode>127.0.0.1</PaperCode> or <PaperCode>[::1]</PaperCode>), with no <PaperCode>?</PaperCode>, <PaperCode>#</PaperCode> or sign-in details. A trailing slash is dropped.</td></tr>
                    <tr><td>Count</td><td>At most 32 for each panel.</td></tr>
                </tbody>
            </PaperTable>
            <PaperText preset="body" as="p">
                The packer and the daemon both refuse a manifest whose endpoints break these rules.
                Links people open in a browser, such as a developer portal, aren't endpoints. List the services a panel uses for its store page in <PaperLink href="/docs/paperapi/store-listing/">store.services</PaperLink> as well.
            </PaperText>
        </PaperFlex>
    );
}
