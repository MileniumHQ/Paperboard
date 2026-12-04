// A page signs in with what its host injected, whichever computer it asks for.
import { afterEach, expect, test } from "bun:test";
import { resolveCredentials } from "../src/transport/credentials";

const inject = (crane: unknown) => Reflect.set(globalThis, "__PAPERBOARD_CRANE", crane);
afterEach(() => void Reflect.deleteProperty(globalThis, "__PAPERBOARD_CRANE"));
const page = (computerId: string) => resolveCredentials({ computerId, isNode: false, provider: null });

test("a page asking for another computer signs in to its own host, which tunnels there", async () => {
    inject({ computerId: "local", port: 45464, token: "pcp_token" });
    const own = { endpoint: "ws://127.0.0.1:45464", token: "pcp_token" };
    expect(await page("local")).toEqual(own);
    expect(await page("c-other")).toEqual(own);
});

test("a page with no injected credentials, no token or no daemon is refused", async () => {
    for (const crane of [undefined, "text", { port: 45464 }, { port: 45464, token: "" }, { port: 45464, token: 4 }, { token: "pcp_token" }]) {
        inject(crane);
        await expect(page("c-other")).rejects.toThrow("no injected crane credentials");
    }
});
