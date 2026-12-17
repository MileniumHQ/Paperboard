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
                A service's state is never copied: each keeps its own, and a call goes to the computer it is about.{" "}
                <PaperCode>sharedBy</PaperCode> holds the few small values all of them have in common.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCode block language="tsx">
{`import { everywhere } from "@mileniumhq/paperapi";
import { createStateSignal } from "@mileniumhq/paperui";
import { onCleanup } from "solid-js";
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
sharedBy(contract: PanelContract): Shared;
computersApi.list(): Promise<Computer[]>;
computersApi.onChanged(listener: () => void): () => void;

interface Computer {
    /** the id every paired computer knows it by */
    id: string;
    name: string;
    /** the chosen icon, emoji or monogram, or the detected icon when none was chosen */
    icon: PaperSymbol;
    /** the one this document is connected to */
    isThis: boolean;
    /** whether it answered when last asked; the one this document is connected to always has */
    online: boolean;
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
    status: "connecting" | "connected" | "off" | "outdated" | "missing" | "disabled";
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
    /** the devices plugged into it: DeviceApi, on the Devices API page */
    readonly devices: DeviceApi;
    readonly ports: typeof portApi;
    readonly backups: typeof backupApi;
    readonly blocks: Pick<typeof blocksApi, "list" | "projects" | "templates" | "choices" | "typeChoices" | "onRegistryChange">;
    readonly packages: typeof packageApi;
    readonly secrets: typeof secretsApi;
    readonly system: typeof systemApi;
    readonly terminals: typeof terminalApi;
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="shared">sharedBy</PaperText>
            <PaperText preset="body" as="p">
                Some things belong to no one computer: saved commands, the order of a list that mixes all of them. A contract names them in <PaperCode>shared</PaperCode>, and the page and the service read and change them.
                Every paired computer holds the same copy, so it works while the others are off, and with one computer.
            </PaperText>
            <PaperCode block language="tsx">
{`// the contract
export const contract = defineContract(PANEL_ID, {
    shared: { bookmarks: shape.object({ label: shape.text(), url: shape.text() }) },
});

// the page, or the service
const shared = sharedBy(contract);
await shared.ready();
shared.fields.bookmarks.all(); // { b1: { label: "Docs", url: "https://example.com" } }
await shared.fields.bookmarks.set("b2", { label: "Status", url: "https://example.com/status" });
await shared.fields.bookmarks.delete("b1");
const stop = shared.subscribe(() => show(shared.fields.bookmarks.all()));
shared.dispose();`}
            </PaperCode>
            <PaperCode block language="tsx">
{`interface Shared {
    readonly fields: { readonly [field]: SharedField };
    /** once they are read; rejects with why they can't be */
    ready(): Promise<void>;
    /** hears each change, made here or on another computer */
    subscribe(listener: () => void): () => void;
    dispose(): void;
}

interface SharedField {
    all(): Readonly<Record<string, Value>>;
    get(name: string): Value | undefined;
    /** shown at once; rejects when it wasn't kept, and what stands shows again */
    set(name: string, value: Value): Promise<void>;
    /** takes it out, for every computer */
    delete(name: string): Promise<void>;
}`}
            </PaperCode>
            <PaperTextList>
                <li>The newest change to a name wins. Two people changing different names both keep theirs, so give each thing a name of its own instead of keeping a list in one.</li>
                <li>A change made while a computer is off reaches it once it is back. Computers that were never on together since haven't met, so they can't agree yet.</li>
                <li>Every computer reads what is shared, and so does anyone who can use one. Keep secrets in <PaperLink href="/docs/paperapi/secrets/">Secrets</PaperLink>.</li>
                <li>Each panel has a file of its own, <PaperCode>sync/&lt;panel id&gt;.json</PaperCode>, and only panels that differ are sent between computers.</li>
                <li>A panel shares at most 200 values, 16 KB each and 256 KB in all, whatever the others share. A value's name is at most 128 characters, and a field's at most 64, without a slash.</li>
                <li>What was deleted stays deleted, however long a computer was off. A value changed on one computer while another deletes it stays.</li>
                <li>A value this version of the panel can't read is left out, and stays for the version that can.</li>
                <li>What is shared stays when the panel is uninstalled. Deleting the panel's data takes it out on every computer. Each computer keeps its copy when it leaves the others.</li>
            </PaperTextList>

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
                    <tr><td><PaperCode>missing</PaperCode></td><td>It doesn't have the panel yet.</td></tr>
                    <tr><td><PaperCode>disabled</PaperCode></td><td>The panel is disabled there.</td></tr>
                </tbody>
            </PaperTable>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>A page never waits for another computer. <PaperCode>ready</PaperCode> and the page's start-up wait for this one only.</li>
                <li>The state a computer said last is kept by the page's own computer in the panel's <PaperCode>last-seen.json</PaperCode>: a page opened while it is off still shows its rows, after a restart or in a new browser too, with <PaperCode>stale</PaperCode> set: show them as last seen, and ask nothing of them until it answers. A change in the second before the page closes is kept too. It is dropped when the computer leaves. The file holds 768 KB in all, the computers in the list's order: one that no longer fits beside those before it isn't kept, so keep the state a list, not a panel's whole data.</li>
                <li>A row is known by its computer and its id: ids are made on each computer by itself.</li>
                <li>Say which computer only when there are several. A <PaperLink href="/docs/paperui/papermediacard/">PaperMediaCard</PaperLink> says it in its <PaperCode>overline</PaperCode>. <PaperLink href="/docs/paperui/papercomputerselect/">PaperComputerSelect</PaperLink> goes below a new project's name, and shows nothing with one computer.</li>
                <li>What a list and an open page say while a computer is away is <PaperLink href="/docs/paperui/papercomputeraway/">PaperComputerAway</PaperLink> and PaperComputerNotes.</li>
                <li>A call to a computer that is off rejects. Nothing is queued.</li>
                <li><PaperCode>devices</PaperCode> is the <PaperLink href="/docs/paperapi/devices/">Devices API</PaperLink> for one computer; <PaperCode>devicesApi</PaperCode> lists every computer's at once.</li>
                <li>The plain <PaperCode>fileApi</PaperCode>, <PaperCode>portApi</PaperCode> and the others act on the computer the page was served for. Anything about one computer's project goes through <PaperCode>onComputer</PaperCode>.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
