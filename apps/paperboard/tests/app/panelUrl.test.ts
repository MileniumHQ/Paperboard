// panelUrl: where the shell loads a panel from, per host. Electron gives
// each panel its own panel:// origin; a browser host gives it the folder its
// wire names, or one under /_panel/ on the shell's own origin with the bridge
// key a panel's page needs for its daemon token.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const KEY = "k".repeat(43);
const saved = { window: (globalThis as any).window, location: (globalThis as any).location, localStorage: (globalThis as any).localStorage };
let shell: typeof import("../../src/renderer/src/lib/shell");

beforeAll(async () => {
    // paperapi wires its frame listeners on import
    (globalThis as any).window = { addEventListener: () => undefined, removeEventListener: () => undefined };
    const url = new URL("https://app.example.com/");
    (globalThis as any).location = { protocol: url.protocol, host: url.host, origin: url.origin };
    (globalThis as any).localStorage = { getItem: (name: string) => (name === "paperboard.bridgeKey" ? KEY : null) };
    shell = await import("../../src/renderer/src/lib/shell");
});

afterAll(() => {
    (globalThis as any).window = saved.window;
    (globalThis as any).location = saved.location;
    (globalThis as any).localStorage = saved.localStorage;
});

describe("panelUrl in a browser host", () => {
    test("the panel's folder on the shell's own origin", () => {
        expect(shell.panelUrl("k3m9x2", "dev.paperboard.terminal", "?generation=1")).toBe(
            `https://app.example.com/_panel/k3m9x2/dev.paperboard.terminal/?generation=1&_bridge=${KEY}`,
        );
        expect(shell.panelUrl("k3m9x2", "dev.paperboard.terminal", "./branding/icon.png")).toBe(
            `https://app.example.com/_panel/k3m9x2/dev.paperboard.terminal/branding/icon.png?_bridge=${KEY}`,
        );
        expect(shell.panelUrl("k3m9x2", "dev.paperboard.terminal", "widget.html?generation=2")).toBe(
            `https://app.example.com/_panel/k3m9x2/dev.paperboard.terminal/widget.html?generation=2&_bridge=${KEY}`,
        );
    });

    test("the folder the host's wire names, when it serves panels elsewhere", () => {
        (globalThis as any).window.paperboardShell = {
            browser: true,
            panelFolder: (computerId: string, panelId: string) => `https://panels.example.com/_panel/cloud-${computerId}/${panelId}/`,
        };
        try {
            expect(shell.panelUrl("local", "dev.paperboard.terminal", ".//branding/icon.png")).toBe(
                "https://panels.example.com/_panel/cloud-local/dev.paperboard.terminal/branding/icon.png",
            );
        } finally {
            delete (globalThis as any).window.paperboardShell;
        }
    });
});
