// Another panel on the test daemon (test/helpers/crane.ts starts it), as its
// own process with its own panel token, doing what its role names:
//
//   fixture  "Fixture Panel" offering blocks: Greet, Count Players, Someone
//            Joined, and Next Line, a text value that reads the lines the
//            test queued, one per read ({ do: "lines", lines })
//   late     "Late Panel" offering Wave, whose To dropdown fails as a panel
//            not set up yet does
//   files    "Files Panel" offering Big File, a file bigger than one message
//            can carry, made as it's read, and Measure, the size and SHA-256
//            of a file it's handed, read as it comes
//   secrets  "Secrets Panel" offering Secret Length, the length of a secret
//            it's handed, and Refuse, which fails saying the text it's given
//   window   another Blocks window: it makes the service's calls
//            ({ do: "call", name, input }), reads its state ({ do: "state" })
//            and keeps a Secret block's secret in Blocks' vault
//            ({ do: "vault", name, value })
//
// It says it is ready once its blocks are registered, and answers each
// request the test sends over IPC.
import { bigFile, measure } from "./bigFile";
import { blockFile, blockFileStream, blocksApi, errorMessage, readBlockSecret, secretsApi, serviceClient, type BlockFile, type BlockSecret, type BlockSet } from "@mileniumhq/paperapi";
import { blocksContract } from "../../src/panel";

const role = process.argv[2];
// as a real panel service does (paperapi's definePanelService), it ends when
// the process that started it is gone: a test file that never stopped it, or
// a run that was killed, leaves nothing running
process.once("disconnect", () => process.exit(0));
const panelId = process.env.PAPERBOARD_PANEL_ID!;
const lines: string[] = [];

const SETS: Record<string, BlockSet> = {
    fixture: {
        commands: [
            { id: "greet", name: "Greet", text: "Greet {who}", inputs: { who: { type: "text", name: "Who" } }, run: () => undefined },
            { id: "count", name: "Count Players", text: "Count players", output: "number", outputName: "Players", run: () => 0 },
        ],
        values: [
            {
                id: "next-line",
                name: "Next Line",
                type: "text",
                read: () => {
                    const line = lines.shift();
                    if (line === undefined) throw new Error("the test queued no line to read");
                    return line;
                },
            },
        ],
        events: [{ id: "joined", name: "Someone Joined", values: { who: { type: "text", name: "Who" } } }],
    },
    files: {
        values: [
            { id: "big", name: "Big File", type: "file", read: () => blockFile("world.zip", "application/zip", bigFile()) },
            { id: "measure", name: "Measure", text: "measure {file}", inputs: { file: { type: "file", name: "File" } }, type: "text", read: async ({ file }: { file: BlockFile }) => measure(await blockFileStream(file)) },
        ],
    },
    secrets: {
        values: [
            {
                id: "secret-length",
                name: "Secret Length",
                text: "length of {token}",
                inputs: { token: { type: "secret", name: "Token" } },
                type: "number",
                read: async ({ token }: { token: BlockSecret }) => (await readBlockSecret(token)).length,
            },
        ],
        commands: [
            {
                id: "refuse",
                name: "Refuse",
                text: "Refuse {said}",
                inputs: { said: { type: "text", name: "Text" } },
                run: ({ said }: { said: string }) => {
                    throw new Error(`the server refused ${said}`);
                },
            },
        ],
    },
    late: {
        commands: [
            {
                id: "wave",
                name: "Wave",
                text: "Wave at {to}",
                inputs: { to: { type: "text", name: "To" } },
                run: () => undefined,
            },
        ],
    },
};

const window = role === "window" ? serviceClient(blocksContract) : null;

async function answer(request: Record<string, any>): Promise<unknown> {
    if (request.do === "lines" && role === "fixture") return void lines.push(...request.lines);
    if (request.do === "register" && SETS[role ?? ""]) return blocksApi.panel(panelId).register(SETS[role!]!);
    if (request.do === "call" && window) return (window.calls as Record<string, (input: unknown) => Promise<unknown>>)[request.name]!(request.input);
    if (request.do === "state" && window) return window.state.refresh();
    if (request.do === "vault" && window) return secretsApi.set(request.name, request.value, panelId);
    if (request.do === "list") return blocksApi.list();
    throw new Error(`the ${role} panel does not do ${JSON.stringify(request)}`);
}

process.on("message", (message: any) => {
    if (message?.type !== "ask") return;
    answer(message.request).then(
        (result) => process.send!({ type: "answer", id: message.id, result: result ?? null }),
        (err: unknown) => process.send!({ type: "answer", id: message.id, error: errorMessage(err) }),
    );
});

const set = SETS[role ?? ""];
if (set) await blocksApi.panel(panelId).register(set);
else if (window) await window.state.refresh();
else throw new Error(`no such role: ${role}`);
process.send!({ type: "paperboard:service-ready", panelId });
