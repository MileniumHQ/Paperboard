// `paperapi blocks`, `run`, `read` and `listen`: what panels offer, from a terminal or a script in
// any language. Blocks are named as Paperboard's MCP names them, so an ID from there works here.
import { PAPERBOARD, Paperboard, PaperboardError, type Block, type Inputs, type Offer } from "../client";
import { CliError, EXIT_OK, usageError, type Output } from "./output";

export interface Where {
    computer?: string;
}

export function parseBlockInputs(text: string | undefined): Inputs {
    if (text === undefined) return {};
    let inputs: unknown;
    try {
        inputs = JSON.parse(text);
    } catch (err) {
        throw usageError(`The inputs aren't JSON: ${(err as Error).message}`, `Quote them for your shell: '{"name":"Ada"}'.`);
    }
    if (typeof inputs !== "object" || inputs === null || Array.isArray(inputs)) throw usageError("The inputs are one JSON object", `Name each: '{"name":"Ada"}'.`);
    return inputs as Inputs;
}

/** What a block gave, as JSON. What's secret in it is never shown. */
function shown(value: unknown, space?: number): string {
    const hide = (_: string, own: unknown) => {
        const fields = typeof own === "object" && own !== null ? Object.entries(own) : [];
        return fields.length === 1 && fields[0][0] === "secret" && typeof fields[0][1] === "string" ? "(a secret, which isn't shown)" : own;
    };
    return JSON.stringify(value, hide, space) ?? "null";
}

/** Does it with the Paperboard that's running here, and says why as this command line does when that fails. */
async function using<T>(does: (paperboard: Paperboard) => Promise<T>): Promise<T> {
    let paperboard: Paperboard | undefined;
    try {
        paperboard = await Paperboard.connect();
        return await does(paperboard);
    } catch (err) {
        throw err instanceof PaperboardError ? new CliError(err.message) : err;
    } finally {
        paperboard?.close();
    }
}

function find(offer: Offer, entry: string): Block | undefined {
    const name = entry.slice(entry.lastIndexOf("/") + 1);
    return offer.blocks.find((own) => `${own.kind}.${own.id}` === name);
}

function line(block: Block, output: Output): string {
    const inputs = (block.inputs ?? []).map((own) => `${own.key}${own.maybe || own.default !== undefined ? "?" : ""}: ${own.type}`).join(", ");
    const name = `${block.set ? "{project}/" : ""}${block.kind}.${block.id}`;
    const gives = block.gives ? ` → ${block.gives}` : "";
    return `${output.out.bold(name)}  ${block.name}${output.out.dim(`${inputs ? ` (${inputs})` : ""}${gives}`)}${block.dangerous ? `  ${output.out.red("dangerous")}` : ""}`;
}

/** The panels with blocks, or one's blocks. */
export function runBlocks(panel: string | undefined, how: Where & { json?: boolean }, output: Output): Promise<number> {
    return using(async (paperboard) => {
        if (panel === undefined) {
            const panels = (await paperboard.panels(how)).filter((own) => own.blocks);
            if (how.json) output.line(JSON.stringify(panels, null, 2));
            else for (const [id, name] of [[PAPERBOARD, "Paperboard"], ...panels.map((own) => [own.id, own.name.en ?? own.id])]) output.line(`${output.out.bold(id)}  ${name}`);
            return EXIT_OK;
        }
        const offer = await paperboard.offer(panel, how);
        if (how.json) {
            output.line(JSON.stringify(offer, null, 2));
            return EXIT_OK;
        }
        for (const project of offer.projects) output.line(`project ${output.out.bold(project.id)}  ${project.name}`);
        for (const block of offer.blocks) output.line(line(block, output));
        output.note(output.err.dim(`A block's ID is ${panel}:block, or ${panel}:project/block.`));
        return EXIT_OK;
    });
}

export function runCommand(id: string, inputs: string | undefined, how: Where & { dangerous?: boolean }, output: Output): Promise<number> {
    const given = parseBlockInputs(inputs);
    return using(async (paperboard) => {
        const [panel, entry] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
        if (id.includes(":") && !how.dangerous && find(await paperboard.offer(panel, how), entry)?.dangerous) {
            throw usageError(`${id} is dangerous: it can't be undone`, "Run it with --dangerous if that's what you want.");
        }
        output.line(shown(await paperboard.run(id, given, how), 2));
        return EXIT_OK;
    });
}

export function runRead(id: string, inputs: string | undefined, how: Where, output: Output): Promise<number> {
    const given = parseBlockInputs(inputs);
    return using(async (paperboard) => {
        output.line(shown(await paperboard.read(id, given, how), 2));
        return EXIT_OK;
    });
}

/** Prints what each event tells, or a value as it changes, to a line each. */
export function runListen(id: string, inputs: string | undefined, how: Where, output: Output, stopped: Promise<void>): Promise<number> {
    const given = parseBlockInputs(inputs);
    return using(async (paperboard) => {
        await new Promise<void>((done, failed) => {
            paperboard.listen(id, given, (values) => output.line(shown(values)), { ...how, failed });
            void stopped.then(done);
        });
        return EXIT_OK;
    });
}
