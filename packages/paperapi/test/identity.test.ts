import { afterEach, describe, expect, test } from "bun:test";
import { captureServiceBootContext, serviceBootContext } from "../src/boot";
import { grantedComputerId, panelAssetUrl, resolvePanelId, thisComputerId } from "../src/identity";
import { panelPath, parsePanelPath } from "../src/panelPath";
import { closeTransport, getTransport } from "../src/ipc";

const BOOT_ENV = ["PAPERBOARD_PANEL_ID", "PAPERCRANE_PANEL_TOKEN", "PAPERCRANE_PORT", "PAPERCRANE_TOKEN", "PAPERBOARD_COMPUTER_ID"];
const g = globalThis as any;

afterEach(() => {
    for (const name of BOOT_ENV) delete process.env[name];
    delete g.__PAPERBOARD_SERVICE_BOOT;
    delete g.__PAPERBOARD_CRANE;
    delete g.window;
    delete g.location;
    // leave no captured context for the next test (or file)
    captureServiceBootContext();
});

function env(values: Record<string, string>): void {
    for (const [k, v] of Object.entries(values)) process.env[k] = v;
}

// Services boot only on their scoped token.
describe("services boot only on their scoped token", () => {
    test("the spawned-service env boots on the scoped token, which wins over a master token", () => {
        env({ PAPERBOARD_PANEL_ID: "dev.a", PAPERCRANE_PANEL_TOKEN: "pcp_scoped", PAPERCRANE_PORT: "4100", PAPERCRANE_TOKEN: "master" });
        expect(captureServiceBootContext()).toEqual({ panelId: "dev.a", token: "pcp_scoped", port: 4100 });
    });

    test("a master token alone yields no context", () => {
        env({ PAPERBOARD_PANEL_ID: "dev.a", PAPERCRANE_PORT: "4100", PAPERCRANE_TOKEN: "master" });
        expect(captureServiceBootContext()).toBeNull();
        expect(serviceBootContext()).toBeNull();
    });

    test("a malformed boot context fails closed", () => {
        for (const bad of [{ panelId: "", token: "t", port: 1 }, { panelId: "dev.a", token: "", port: 1 }, { panelId: "dev.a", token: "t", port: 0 }, { panelId: "dev.a", token: "t", port: "4100" }, null]) {
            g.__PAPERBOARD_SERVICE_BOOT = bad;
            expect(captureServiceBootContext()).toBeNull();
            expect(g.__PAPERBOARD_SERVICE_BOOT).toBeUndefined();
        }
        env({ PAPERBOARD_PANEL_ID: "dev.a", PAPERCRANE_PANEL_TOKEN: "pcp", PAPERCRANE_PORT: "not-a-port" });
        expect(captureServiceBootContext()).toBeNull();
    });
});

// Panel and computer identity are granted, never inferred.
describe("panel and computer identity are granted, never inferred", () => {
    test("a page gets its identity from host injection, never from its hostname", () => {
        g.window = {};
        g.location = { protocol: "http:", host: "local.dev.spoofed.localhost:5173", hostname: "local.dev.spoofed.localhost" };
        expect(resolvePanelId()).toBe("");
        expect(() => grantedComputerId()).toThrow("Paperboard computer identity was not injected");

        g.__PAPERBOARD_CRANE = { computerId: "c-remote", panelId: "dev.real" };
        expect(resolvePanelId()).toBe("dev.real");
        expect(grantedComputerId()).toBe("c-remote");
    });

    test("a service gets its panel from the granted boot context, and a plain Node process is local with no panel", () => {
        expect(resolvePanelId()).toBe("");
        expect(grantedComputerId()).toBe("local");
        env({ PAPERBOARD_PANEL_ID: "dev.svc", PAPERCRANE_PANEL_TOKEN: "pcp", PAPERCRANE_PORT: "4100" });
        captureServiceBootContext();
        expect(resolvePanelId()).toBe("dev.svc");
    });

    test("a service is told which computer it runs on: that one is its own connection, and any other is reached through it", () => {
        env({ PAPERBOARD_PANEL_ID: "dev.svc", PAPERCRANE_PANEL_TOKEN: "pcp", PAPERCRANE_PORT: "4100", PAPERBOARD_COMPUTER_ID: "c-0123456789abcdef" });
        expect(captureServiceBootContext()).toEqual({ panelId: "dev.svc", token: "pcp", port: 4100, computerId: "c-0123456789abcdef" });
        expect(thisComputerId()).toBe("c-0123456789abcdef");
        try {
            expect(getTransport("c-0123456789abcdef")).toBe(getTransport("local"));
            expect(getTransport("c-fedcba9876543210").computerId).toBe("c-fedcba9876543210");
        } finally {
            closeTransport("local");
            closeTransport("c-fedcba9876543210");
        }
    });
});

// A browser host names a computer in its panels' paths its own way.
describe("a sibling panel's asset is beside the panel's own folder", () => {
    test("a host that calls the granted computer something else in its paths keeps the sibling in that computer's folder", () => {
        // Paperboard Cloud: the grant says "local", the path says the Cloud id
        const cloudId = "_B8eHRwbGhkYFxYVFBMSERAPDg0MCwoJCAcGBQQDAgE";
        g.window = {};
        g.location = { protocol: "https:", host: "panels.example", pathname: panelPath(cloudId, "dev.picker", "index.html") };
        g.__PAPERBOARD_CRANE = { computerId: "local", panelId: "dev.picker" };
        expect(panelAssetUrl("dev.other", "icon.svg")).toBe(`https://panels.example/_panel/${cloudId}/dev.other/icon.svg`);

        // outside a panel folder it's the granted computer's panel:// address
        g.location = { protocol: "https:", host: "panels.example", pathname: "/" };
        expect(panelAssetUrl("dev.other", "icon.svg")).toBe("panel://local.dev.other/icon.svg");

        // a grant that names no computer is refused even where the path would do
        g.location = { protocol: "https:", host: "panels.example", pathname: panelPath(cloudId, "dev.picker", "index.html") };
        g.__PAPERBOARD_CRANE = { panelId: "dev.picker" };
        expect(() => panelAssetUrl("dev.other", "icon.svg")).toThrow("Paperboard computer identity was not injected");
    });

    test("a computer's path segment may start with _ or -, never be a dot segment", () => {
        for (const id of ["_abc", "-abc", "local", "c.1"]) expect(parsePanelPath(panelPath(id, "dev.a"))?.computerId).toBe(id);
        for (const id of [".", "..", ".hidden", "a/b", ""]) expect(() => panelPath(id, "dev.a")).toThrow();
    });
});
