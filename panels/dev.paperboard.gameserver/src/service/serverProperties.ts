import * as nodePath from "node:path";
import { parseProperties, stringifyServerProperties } from "../core/properties";
import { PANEL_ID } from "./contract";
import { serializedFileTask } from "./fileWrites";
import type { Server } from "./server";

// a missing file is empty; a failed read throws, so nothing treats an
// unreadable file as empty and writes over it
export async function readServerProperties(ctx: Server): Promise<Record<string, string>> {
    const content = await ctx.files.read("server.properties", PANEL_ID);
    return content ? parseProperties(content) : {};
}

/** Changes these keys of server.properties in turn with every other edit of it, keeping the rest; gives what the file holds now. */
export async function writeServerProperties(ctx: Server, values: Record<string, string>): Promise<Record<string, string>> {
    return serializedFileTask(nodePath.join(await ctx.root(), "server.properties"), async () => {
        const next = { ...(await readServerProperties(ctx)), ...values };
        await ctx.files.write("server.properties", stringifyServerProperties(next), PANEL_ID);
        return next;
    });
}
