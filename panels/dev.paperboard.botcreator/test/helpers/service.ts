// Bot Creator's service as the daemon boots it: its own process, running
// src/service.ts (or a stand-in under test/fixtures) with
// PAPERBOARD_PANEL_ID, a scoped panel token the daemon issued and the
// daemon's port, ready once it reports `paperboard:service-ready` over IPC.
// Its Discord, Telegram and Slack are the test's loopback ones, named by the
// panel's endpoints.
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { blocksApi, secretsApi, serviceClient, type ServiceClient } from "@mileniumhq/paperapi";
import { TEST_TRUSTED_ORIGINS_ENV } from "@mileniumhq/paperapi/net";
import { botCreatorContract } from "../../src/contract";
import { BOTS_VERSION, PANEL_ID, tokenName, type StoredBot } from "../../src/bots";
import { setEndpoint, testDaemon } from "./daemon";
import { within } from "./wait";

export { PANEL_ID };
const SERVICE_ENTRY = path.resolve(import.meta.dir, "../../src/service.ts");
const READY_MS = 20_000;
const TEARDOWN = Symbol.for("paperboard.botcreator.test.teardown");

export interface ServiceProcess {
    /** everything the service printed */
    output(): string;
    /** resolves once the service has sent a message of `type` over its process channel */
    heard(type: string): Promise<void>;
    /** SIGTERM, as the daemon stops a service */
    stop(): Promise<void>;
}

const running = new Set<ServiceProcess>();
let registered = false;

/** Stops every service still running (for afterEach). */
export async function stopServices(): Promise<void> {
    for (const service of [...running]) await service.stop();
}

/** Saves bots as the service keeps them, each token in the vault, for the next service to start with. */
export async function savedBots(bots: { stored: StoredBot; token?: string }[]): Promise<void> {
    if (running.size > 0) throw new Error("Stop the service before replacing its bots");
    const daemon = await testDaemon();
    const file = path.join(daemon.dataDir, "configs", `${PANEL_ID}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: BOTS_VERSION, bots: bots.map((b) => b.stored) }));
    for (const { stored, token } of bots) {
        if (token) await secretsApi.set(tokenName(stored.id), token, PANEL_ID);
        else await secretsApi.delete(tokenName(stored.id), PANEL_ID);
    }
}

export function storedBot(id: string, appId: string, extra: Partial<StoredBot> = {}): StoredBot {
    return { id, platform: "discord", name: `Bot ${id}`, avatar: "", applicationId: appId, enabled: true, commands: [], createdAt: Date.now(), ...extra };
}

/**
 * Starts the service (or the stand-in at `entry`) against the test daemon
 * and the loopback platforms it names, each set as the panel's endpoint:
 * `discordApi`, `telegramApi` (the Bot API root) and `slackApi` (the Web API
 * base, ending in /api). A platform it doesn't name is the real one.
 * `trust`: other loopback platforms an endpoint set later may name.
 */
export async function startService(options: { discordApi?: string; telegramApi?: string; slackApi?: string; entry?: string; trust?: string[] }): Promise<ServiceProcess> {
    const daemon = await testDaemon();
    if (!registered) {
        registered = true;
        (globalThis as any)[TEARDOWN].push(stopServices);
    }
    await setEndpoint("discord", options.discordApi ?? null);
    await setEndpoint("telegram", options.telegramApi ?? null);
    await setEndpoint("slack", options.slackApi ?? null);
    const env: Record<string, string | undefined> = {
        ...process.env,
        PAPERBOARD_DIR: daemon.dataDir,
        PAPERBOARD_PANEL_ID: PANEL_ID,
        PAPERCRANE_PANEL_TOKEN: await daemon.panelToken(PANEL_ID),
        PAPERCRANE_PORT: String(daemon.port),
        // the loopback platforms' files and pictures are fetched as public ones would be
        [TEST_TRUSTED_ORIGINS_ENV]: [options.discordApi, options.telegramApi, options.slackApi, ...(options.trust ?? [])].flatMap((api) => (api ? [new URL(api).origin] : [])).join(","),
    };
    delete env.PAPERCRANE_TOKEN;
    const child: ChildProcess = spawn(process.execPath, [options.entry ?? SERVICE_ENTRY], { env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    let log = "";
    // heard from the moment the service is ready, so the close can't be missed
    let stopping = false;
    let released: Promise<void> | null = null;
    child.stdout!.on("data", (chunk: Buffer) => (log += chunk.toString("utf8")));
    child.stderr!.on("data", (chunk: Buffer) => (log += chunk.toString("utf8")));
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const service: ServiceProcess = {
        output: () => log,
        heard: (type) =>
            within(`the Bot Creator service to send ${type}`, new Promise<void>((resolve) => {
                const hear = (message: any) => {
                    if (message?.type !== type) return;
                    child.off("message", hear);
                    resolve();
                };
                child.on("message", hear);
            }), READY_MS, () => log),
        async stop() {
            running.delete(service);
            stopping = true;
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
            await within("the Bot Creator service to exit", exited, READY_MS, () => log);
            // a service that got ready registered its blocks: the daemon drops
            // them when it hears the socket close, which can come after the
            // exit, and the next service's registration is refused until then
            if (released) await within("the daemon to drop the stopped service's blocks", released, READY_MS, () => log);
        },
    };
    running.add(service);
    const ready = new Promise<void>((resolve, reject) => {
        child.on("message", (message: any) => {
            if (message?.type === "paperboard:service-ready" && message.panelId === PANEL_ID) {
                released ??= new Promise<void>((done) => {
                    const off = blocksApi.onRegistryChange((change) => {
                        if (!stopping || (change as { type?: string })?.type !== "socket:closed") return;
                        off();
                        done();
                    });
                });
                resolve();
            }
        });
        void exited.then(() => reject(new Error(`The Bot Creator service exited before it was ready:\n${log}`)));
    });
    await within("the Bot Creator service to report ready", ready, READY_MS, () => log);
    return service;
}

/** The service's own calls, as the panel's page makes them: through its contract. */
// made at the first call, once the test's daemon is up: a client reads the
// service's state from the moment it is made
let client: ServiceClient<typeof botCreatorContract> | null = null;
export const call = new Proxy({} as ServiceClient<typeof botCreatorContract>["calls"], {
    get: (_calls, name) => (client ??= serviceClient(botCreatorContract)).calls[name as keyof ServiceClient<typeof botCreatorContract>["calls"]],
});
