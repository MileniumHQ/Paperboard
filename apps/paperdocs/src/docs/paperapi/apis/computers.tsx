import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function ComputersApiDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Computers</PaperText>
            <PaperText preset="body" as="p">
                A panel runs on every paired computer, and its page shows all of them at once.{" "}
                <PaperCode>everywhere</PaperCode> follows the panel's service on each computer, and <PaperCode>onComputer</PaperCode> gives the panel's APIs on one of them.
                Nothing is copied between computers: each service keeps its own, and a call goes to the computer it is about.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCode block language="tsx">
{`import { everywhere } from "@mileniumhq/paperapi";
import { createStateSignal, PaperComputerSelect } from "@mileniumhq/paperui";
import { contract } from "./contract";

const all = everywhere(contract);
onCleanup(all.dispose);

const [computers, setComputers] = createStateSignal(all.computers());
all.subscribe((next) => setComputers(next));

// every computer's notes, each with the computer it is on
const notes = () => computers().flatMap((computer) =>
    (computer.state?.notes ?? []).map((note) => ({ ...note, computer: computer.id, away: computer.status !== "connected" })));

// a call goes to the computer the note is on
const remove = (note: { id: string; computer: string }) => all.on(note.computer).service(contract).calls.removeNote({ id: note.id });`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="api">API</PaperText>
            <PaperCode block language="tsx">
{`everywhere(contract: PanelContract): Everywhere;
onComputer(id: string): ComputerApis;
computersApi.list(): Promise<Computer[]>;
computersApi.onChanged(listener: () => void): () => void;

interface Computer {
    /** the id every paired computer knows it by */
    id: string;
    name: string;
    /** the one this document is connected to */
    isThis: boolean;
}

interface Everywhere {
    /** every computer, this one first */
    computers(): readonly PanelComputer[];
    /** hears them after each change */
    subscribe(listener: (computers: readonly PanelComputer[]) => void): () => void;
    /** this computer's service's state, once it is read; rejects with why it can't be */
    ready(): Promise<void>;
    on(id: string): ComputerApis;
    dispose(): void;
}

interface PanelComputer extends Computer {
    status: "connecting" | "connected" | "off" | "outdated" | "missing";
    /** why it isn't connected */
    error?: string;
    /** its service's state; undefined while nothing is known of it */
    state?: State;
    /** the state is what was last seen here */
    stale: boolean;
}

interface ComputerApis {
    readonly id: string;
    service(contract: PanelContract, scope?: ScopeValues): ServiceClient;
    readonly files: typeof fileApi;
    readonly ports: typeof portApi;
    readonly backups: typeof backupApi;
    readonly packages: typeof packageApi;
    readonly system: typeof systemApi;
    readonly terminals: typeof terminalApi;
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="status">Status</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Status</th>
                        <th>What it means</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td><PaperCode>connecting</PaperCode></td><td>It hasn't answered yet. With an <PaperCode>error</PaperCode>, it is there and its service isn't; it is asked again every 5 seconds.</td></tr>
                    <tr><td><PaperCode>connected</PaperCode></td><td>Its state is here, and follows every change.</td></tr>
                    <tr><td><PaperCode>off</PaperCode></td><td>It can't be reached. It comes back by itself.</td></tr>
                    <tr><td><PaperCode>outdated</PaperCode></td><td>Its service says something this version of the panel can't read. Ask the person to update.</td></tr>
                    <tr><td><PaperCode>missing</PaperCode></td><td>It doesn't have the panel.</td></tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>A page never waits for another computer. <PaperCode>ready</PaperCode> and the page's start-up wait for this one only.</li>
                <li>The state a computer said last is kept in the page's storage, up to 256 KB, so a page opened while it is off still shows its rows, with <PaperCode>stale</PaperCode> set. It is dropped when the computer leaves.</li>
                <li>A row is known by its computer and its id: ids are made on each computer by itself.</li>
                <li>Say which computer only when there are several. A <PaperLink href="/docs/paperui/papermediacard/">PaperMediaCard</PaperLink> says it in its <PaperCode>overline</PaperCode>. <PaperLink href="/docs/paperui/papercomputerselect/">PaperComputerSelect</PaperLink> goes below a new project's name, and shows nothing with one computer.</li>
                <li>A call to a computer that is off rejects. Nothing is queued.</li>
                <li>The plain <PaperCode>fileApi</PaperCode>, <PaperCode>portApi</PaperCode> and the others act on the computer the page was served for. Anything about one computer's project goes through <PaperCode>onComputer</PaperCode>.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
