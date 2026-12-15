// Every computer's devices as one list, seen on the wire: each answers for
// itself, says which computer it is, and one that can't be asked is named
// with why instead of failing the list.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { computersApi } from "../src/computers";
import { devicesApi } from "../src/devices";
import { configureHostConnection, getTransport } from "../src/ipc";
import { DEVICES_EVENT, PEERS_EVENT } from "../src/channels";
import { startWireServer, type WireServer } from "./helpers/wire";

setDefaultTimeout(30_000);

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

const OWN = { id: "own", name: "Own", icon: "computer", isThis: true, online: true };
const FAR = { id: "far", name: "Far", icon: "dns", isThis: false, online: true };
const device = (computer: string, name: string) => ({ computer, id: `storage-${name}`, kind: "storage", name, mount: `/media/${name}`, space: { total: 100, free: 40 } });

const waitFor = async (what: string, check: () => boolean) => {
    const until = Date.now() + 10_000;
    while (!check()) {
        if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
        // quiet: the poll interval of a deadline-bound wait for a condition
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
};

test("every computer's devices are one list, this one's first; one that can't be asked is named with why", async () => {
    let farAnswers = true;
    server.answer = (action, _params, frame) => {
        if (action === "computers:list") return { computers: [OWN, FAR] };
        if (action !== "devices:list") return {};
        if (!frame.tunnel) return { devices: [device("own", "USB")] };
        if (!farAnswers) throw new Error("It's asleep");
        return { devices: [device("far", "Samsung T7"), device("far", "SD")] };
    };
    const all = await devicesApi.list();
    expect(all.devices.map((d) => `${d.computer}/${d.name}`)).toEqual(["own/USB", "far/Samsung T7", "far/SD"]);
    expect(all.unreachable).toEqual([]);

    farAnswers = false;
    const partly = await devicesApi.list();
    expect(partly.devices.map((d) => d.name)).toEqual(["USB"]);
    expect(partly.unreachable).toEqual([{ computer: "far", name: "Far", error: "It's asleep" }]);
});

test("ejecting goes to the computer the device is in", async () => {
    const ejected: { tunnel: string | null; id: unknown }[] = [];
    server.answer = (action, params, frame) => {
        if (action === "devices:eject") ejected.push({ tunnel: frame.tunnel, id: params.id });
        return action === "computers:list" ? { computers: [OWN, FAR] } : { success: true };
    };
    // which computer this is
    await computersApi.list();
    await devicesApi.eject({ computer: "far", id: "storage-SD" });
    await devicesApi.eject({ computer: "own", id: "storage-USB" });
    expect(ejected.map(({ tunnel, id }) => [tunnel !== null, id])).toEqual([
        [true, "storage-SD"],
        [false, "storage-USB"],
    ]);
});

test("onChanged hears a device change on any computer, and a computer paired since", async () => {
    let computers = [OWN];
    server.answer = (action) => (action === "computers:list" ? { computers } : { devices: [] });
    let heard = 0;
    const stop = devicesApi.onChanged(() => heard++);
    const subscribed = (event: string, times: number) => waitFor(`${event} subscribed`, () => server.requests("events:subscribe").filter((f) => (f.msg.params.events as string[]).includes(event)).length >= times);
    await subscribed(DEVICES_EVENT, 1);
    await getTransport("local").subscriptionsSettled();
    // a connection coming up may say so once: what counts is what comes after
    let before = heard;
    server.emit(DEVICES_EVENT, {});
    await waitFor("the change on this computer", () => heard === before + 1);

    computers = [OWN, FAR];
    before = heard;
    server.emit(PEERS_EVENT, {});
    await waitFor("the computer paired since", () => heard >= before + 1);
    await subscribed(DEVICES_EVENT, 2);
    await getTransport("far").subscriptionsSettled();
    // each computer's change is heard: this one's on the plain connection, the far one's in its tunnel
    before = heard;
    server.emit(DEVICES_EVENT, {});
    await waitFor("the change on both", () => heard === before + 2);

    stop();
    before = heard;
    server.emit(DEVICES_EVENT, {});
    await getTransport("local").call("computers:list", {});
    await getTransport("far").call("computers:list", {});
    expect(heard).toBe(before);
});
