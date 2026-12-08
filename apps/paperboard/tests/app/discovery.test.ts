// The Add computer list follows the network: a computer whose update can't
// be used leaves the list, and the shells are told in one change.
import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { DiscoveredComputer } from "../../src/shared/shellContract";
import { DiscoveryService, type Mdns, type MdnsBrowser } from "../../src/main/communication/discovery";

// a network that announces only what the test emits: asking it to look
// again, or closing it, sends nothing
function network() {
    const browser = Object.assign(new EventEmitter(), { update: () => undefined, stop: () => undefined });
    const mdns: Mdns = { find: () => browser as MdnsBrowser, destroy: () => undefined };
    return { browser, mdns };
}

const workshop = { name: "Workshop", fqdn: "Workshop._papercrane._tcp.local", port: 45464, addresses: ["192.168.1.20"], txt: { id: "workshop" } };

test("a computer whose update has no usable address leaves the list in a single change", () => {
    const { browser, mdns } = network();
    const discovery = new DiscoveryService(() => mdns);
    discovery.start();
    browser.emit("up", workshop);
    expect(discovery.list().map((c) => c.id)).toEqual(["workshop:45464"]);

    const updates: DiscoveredComputer[][] = [];
    discovery.on("update", (list: DiscoveredComputer[]) => updates.push(list));
    browser.emit("srv-update", { ...workshop, port: 0 }, workshop);

    expect(updates).toEqual([[]]);
    expect(discovery.list()).toEqual([]);
    discovery.stop();
});

test("a computer is reached at the address its answer came from, not at a bridge it lists first", () => {
    const { browser, mdns } = network();
    const discovery = new DiscoveryService(() => mdns);
    discovery.start();
    const host = () => discovery.list()[0]?.host;

    browser.emit("up", { ...workshop, addresses: ["172.17.0.1", "192.168.1.20"], referer: { address: "192.168.1.20" } });
    expect(host()).toBe("192.168.1.20");

    // a router that repeats mDNS between networks is not the computer
    browser.emit("up", { ...workshop, referer: { address: "192.168.2.1" } });
    expect(host()).toBe("192.168.1.20");

    browser.emit("up", { ...workshop, addresses: [], referer: { address: "192.168.1.20" } });
    expect(host()).toBe("192.168.1.20");
    discovery.stop();
});

test("a computer is drawn as what it says it is, an older one as its system, and one of a name keeps its place", () => {
    const { browser, mdns } = network();
    const discovery = new DiscoveryService(() => mdns);
    discovery.start();
    browser.emit("up", { ...workshop, txt: { id: "a", name: "Studio", icon: "laptop_mac", os: "darwin" }, addresses: ["192.168.1.30"] });
    browser.emit("up", { ...workshop, txt: { id: "b", name: "Studio", os: "linux" }, addresses: ["192.168.1.21"] });
    browser.emit("up", { ...workshop, txt: { id: "c", name: "Attic", os: "plan9" }, addresses: ["192.168.1.40"] });
    const shown = () => discovery.list().map((c) => [c.name, c.host, c.icon]);
    expect(shown()).toEqual([
        ["Attic", "192.168.1.40", "indeterminate_question_box"],
        ["Studio", "192.168.1.21", "computer"],
        ["Studio", "192.168.1.30", "laptop_mac"],
    ]);
    // the second Studio comes back: the order holds
    browser.emit("down", { ...workshop, txt: { id: "b", name: "Studio", os: "linux" }, addresses: ["192.168.1.21"] });
    browser.emit("up", { ...workshop, txt: { id: "b", name: "Studio", os: "linux" }, addresses: ["192.168.1.21"] });
    expect(shown()).toEqual([
        ["Attic", "192.168.1.40", "indeterminate_question_box"],
        ["Studio", "192.168.1.21", "computer"],
        ["Studio", "192.168.1.30", "laptop_mac"],
    ]);
    discovery.stop();
});
