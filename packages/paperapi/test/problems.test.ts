// What a page's problems and page count do with a computer that is unpaired,
// seen on the wire.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { closeTransport, configureHostConnection, getTransport } from "../src/ipc";
import { announcePage } from "../src/pages";
import { problemsApi } from "../src/problems";
import { startWireServer, type Frame, type WireServer } from "./helpers/wire";

setDefaultTimeout(30_000);

const PANEL = "test.problems";

let server: WireServer;
let restore: () => void;
beforeEach(async () => {
    server = await startWireServer();
    restore = configureHostConnection(async () => ({ port: server.port, token: server.token }));
});
afterEach(async () => {
    restore();
    await server.close();
});

const isAction = (action: string) => (f: Frame) => f.msg?.action === action;
const dials = () => server.frames.filter((f) => f.msg?.type === "remote:open").length;
// past the problem line's first retries and the transport's reconnect delays
const waitOutRetries = () => new Promise((resolve) => setTimeout(resolve, 1_500)); // quiet: waits out the retry backoff to see nothing happen

test("a problem for a computer that is unpaired waits without dialing it, and is sent once it is paired again", async () => {
    const far = getTransport("unpaired-problem");
    await far.ensureConnected();
    let held = true;
    server.answer = (action) => (action === "problems:report" && held ? new Promise(() => {}) : {});
    problemsApi.report(PANEL, { key: "poll", title: "The poll failed", message: "It timed out" }, "unpaired-problem");
    await server.next("the report", isAction("problems:report"));

    // unpaired while it travelled: the call is rejected, and the line holds it at once, not as a failure to retry
    const logged: string[] = [];
    const error = console.error;
    console.error = (...said: unknown[]) => void logged.push(said.map(String).join(" "));
    try {
        far.suspend();
        await waitOutRetries();
    } finally {
        console.error = error;
    }
    expect(logged.filter((line) => line.includes("could not reach"))).toEqual([]);
    expect(dials()).toBe(1);
    expect(server.connections()).toBe(0);

    // paired again: what waited is sent on the new connection
    held = false;
    far.keepConnected();
    await server.next("the report again", (f) => isAction("problems:report")(f) && f.conn === 1);
    expect(server.requests("problems:report").map((f) => f.msg.params.key)).toEqual(["poll", "poll"]);
    // answered in order: the report was too, and nothing is left to send
    await far.call("computers:list", {});
    closeTransport("unpaired-problem");
});

test("a page count the connection failed is announced again, not reported over it", async () => {
    let answer: "hold" | "refuse" | "ok" = "hold";
    server.answer = (action) => {
        if (action !== "pages:open") return {};
        if (answer === "hold") return new Promise(() => {});
        if (answer === "refuse") throw new Error("Pages can't be counted");
        return {};
    };
    announcePage(PANEL, "unpaired-page");
    await server.next("the announcement", isAction("pages:open"));
    const far = getTransport("unpaired-page");

    far.suspend();
    await waitOutRetries();
    expect(server.requests("problems:report")).toEqual([]);
    expect(dials()).toBe(1);

    // back, and refused while connected: that is a problem
    answer = "refuse";
    far.keepConnected();
    const reported = await server.next("the refusal's problem", isAction("problems:report"));
    expect(reported.msg.params).toMatchObject({ panelId: PANEL, key: "paperapi:pages", message: "Pages can't be counted" });
    await far.call("computers:list", {});
    closeTransport("unpaired-page");
});
