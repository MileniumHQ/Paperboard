// A server's blocks as Blocks runs them, without the daemon: registered in a
// Blocks registry in memory, so each definition is checked as the daemon
// checks it, and each run fills defaults and checks inputs and choices first.
import { memoryBlocks } from "@mileniumhq/paperapi";
import type { Server } from "../../src/service/server";
import { availableBlocks, sharedTypes } from "../../src/service/blocks";
import { PANEL_ID } from "../../src/servers";

/** the blocks the server's game gives, offered as the panel offers them: only those its software can run */
export async function gameBlocks(server: Server) {
    const memory = memoryBlocks(PANEL_ID);
    await memory.panel.register({ types: sharedTypes(() => [], () => []) });
    const project = await memory.defineProject({ id: server.id, name: server.name });
    await project.replace(availableBlocks(server, await server.game.blocks!()));
    const scope = { project: server.id };
    return {
        /** the ids offered, "command.x" and "value.x", sorted */
        ids: () => memory.list().map((b) => b.entry.slice(server.id.length + 1)).sort(),
        run: <T = any>(command: string, inputs: Record<string, unknown> = {}) => memory.run<T>(command, inputs, scope),
        read: <T = any>(value: string, inputs: Record<string, unknown> = {}) => memory.read<T>(value, inputs, scope),
        choices: (entry: string, input: string, inputs?: Record<string, unknown>) => memory.choices(`${server.id}/${entry}`, input, inputs),
    };
}
