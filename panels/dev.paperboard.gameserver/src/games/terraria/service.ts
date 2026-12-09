import type { Server } from "../../service/server";
import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { packages as packageApi } from "../../service/api";
import { initialServerState } from "../../service/initialState";
import { appendCapped } from "../../service/types";
import type { GameService } from "../serviceTypes";
import {
    assertHost, exclusive, exists, fileStamp, hostSupportHere, offlineBackup, pushChat, redact, report,
    serverSecret, settingPort, settled, singleLine, unlessMissing, waitUntil, writePrivate,
} from "../serviceKit";
import { terraria } from "./index";
import { configText, validateOptions, worldName } from "./config";
import { archiveFor, entrypoint, installDirectories, releases, SOFTWARE, softwareName, terrariaSoftware, tmodloaderReleaseFor, tmodloaderReleases, TMODLOADER_ENTRYPOINT, type TerrariaSoftware } from "./catalog";
import { ModStore, SAVE_DIR } from "./modStore";
import { searchWorkshop, workshopItems, type ModscanSort } from "../steam/modscan";
import { addonStageDir } from "../../core/addonUpload";
import { install } from "./install";
import { recoverRelease } from "../releaseSwap";
import { consoleInput } from "./windows";
import { XNA_4 } from "../windowsRuntime";
import { provideWindowsRuntime } from "../windowsRuntimeInstall";
import { discardUpload, importUpload, inspectUpload, listWorlds, trashWorld, UPLOAD_DIR } from "./worldStore";
import { options, WORLD_GENERATION } from "./index";
import { parseConsoleLine, playerName, PlayerStore, stripPrompt, type ConsoleEvent } from "./roster";
import { TRIGGER_IDS } from "../../service/contract";

const GAME = "terraria";
const PROC = "terraria-server";
const DEFAULT_PORT = 7777;
/** A console line Terraria writes for a failure; its own start banner isn't one. */
const isError = (line: string) => /error|exception/i.test(line) && !/^Error Logging Enabled\.?$/i.test(line);

/** One server's part of the game: its process, console, settings files and players are its own. */
export function terrariaService(ctx: Server): GameService {
    const local = {
        modsBusy: false,
        busy: false,
        ready: false,
        password: "",
        prompts: 0,
        partialPrompt: false,
        // addresses Paperboard's own listener checks connected from
        probes: [] as string[],
        queries: 0,
        listed: [] as { name: string; address: string }[],
        store: null as PlayerStore | null,
        // "Error Logging Enabled." is a notice every start prints, not an error
    };
    const hostFor = (software: TerrariaSoftware) => hostSupportHere(terraria, { software, version: "" });
    const host = (software: TerrariaSoftware) => assertHost(terraria, { software, version: "" });
    /** a server is vanilla until its setup installs something else */
    const softwareOf = (saved: Record<string, unknown>) => terrariaSoftware(saved.software ?? "vanilla");
    const joinPassword = serverSecret(ctx, GAME, "join-password");
    /** Writes serverconfig.txt; the password is in it only while the server runs. */
    async function generate(password: string) {
        const directory = await ctx.root();
        await fs.mkdir(path.join(directory, "worlds"), { recursive: true });
        const file = path.join(directory, "serverconfig.txt");
        const existing = await unlessMissing(fs.readFile(file, "utf8"), "");
        // a run on a port that moved because the saved one was taken opens the moved one
        const port = ctx.runPort("terraria", Number(ctx.settings.port ?? DEFAULT_PORT));
        await writePrivate(file, configText(directory, { ...ctx.settings, port }, password, existing));
    }
    async function loadOptions() {
        const saved = ctx.settings;
        ctx.setState({ serverSoftware: softwareOf(saved), serverVersion: String(saved.version ?? ""), serverPort: String(saved.port ?? DEFAULT_PORT), serverMotd: String(saved.motd ?? ""), gameSettings: { ...saved, password: await joinPassword.found() } });
    }
    const worldStamp = async () => fileStamp(path.join(await ctx.root(), "worlds", `${worldName(ctx.settings.world ?? "World")}.wld`), "Terraria's world file");
    async function save() {
        if (ctx.state.serverStatus !== "online") throw new Error("Start Terraria before saving");
        const before = await worldStamp();
        const prompts = local.prompts;
        await ctx.process.write(PROC, "save\n");
        // 1.4.5.8 prints no 'World saved' line. Its console returns ': ' only
        // after save/validation/backup finishes. Require both that response and
        // a changed, nonempty world file; a prompt alone is not a save proof.
        await waitUntil(async () => local.prompts > prompts && await worldStamp() !== before, 120_000, "Terraria to save (console prompt and changed world file)", 50);
    }
    /** Set up by initialize, so console lines can queue roster writes before they publish state. */
    function store() { const s = local.store; if (!s) throw new Error("Terraria's player roster is not ready"); return s; }
    const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    /** Asks the server who is connected; the answer is read back by observeLine and kept out of the console. */
    function queryPlayers() {
        local.queries++;
        ctx.process.write(PROC, "playing\n").catch(err => { local.queries = Math.max(0, local.queries - 1); report(ctx, "Could not list Terraria's players", err); });
    }
    /** The online player's name as Terraria spells it; kick and ban match it exactly. */
    function onlineName(name: string) {
        return settled(ctx, "Terraria") ? ctx.state.onlinePlayers.find(p => sameName(p, name)) : undefined;
    }
    /** Applies a console line to the roster and chat. Returns true for an answer to Paperboard's own `playing`. */
    function observePlayers(event: ConsoleEvent): boolean {
        switch (event.kind) {
            case "join": {
                ctx.setState(prev => ({
                    onlinePlayers: prev.onlinePlayers.some(p => sameName(p, event.name)) ? prev.onlinePlayers : [...prev.onlinePlayers, event.name],
                    seenPlayers: prev.seenPlayers.some(p => sameName(p, event.name)) ? prev.seenPlayers : appendCapped(prev.seenPlayers, event.name),
                }));
                pushChat(ctx, { event: "join", sender: event.name, text: `${event.name} has joined.` });
                ctx.trigger(TRIGGER_IDS.playerJoined, event.name);
                // the join line has no address; `playing` lists it for bans
                queryPlayers();
                return false;
            }
            case "leave": {
                store().remember(event.name).catch(err => report(ctx, `Could not record ${event.name} leaving`, err));
                ctx.setState(prev => ({ onlinePlayers: prev.onlinePlayers.filter(p => !sameName(p, event.name)) }));
                pushChat(ctx, { event: "leave", sender: event.name, text: `${event.name} has left.` });
                ctx.trigger(TRIGGER_IDS.playerLeft, event.name);
                return false;
            }
            case "chat": {
                ctx.trigger(TRIGGER_IDS.chatMessage, pushChat(ctx, { sender: event.sender, content: event.content, text: `<${event.sender}> ${event.content}` }));
                return false;
            }
            case "server": {
                pushChat(ctx, { event: "server", content: event.content, text: `<Server> ${event.content}` });
                return false;
            }
            case "listed": {
                local.listed = [...local.listed, { name: event.name, address: event.address }];
                return local.queries > 0;
            }
            case "count": {
                const listed = local.listed; local.listed = [];
                const ours = local.queries > 0;
                if (ours) local.queries--;
                const s = store();
                Promise.all(listed.map(p => s.remember(p.name, p.address))).catch(err => report(ctx, "Could not record Terraria's players", err));
                ctx.setState(prev => ({
                    onlinePlayers: listed.map(p => p.name),
                    seenPlayers: listed.reduce((seen, p) => seen.some(s => sameName(s, p.name)) ? seen : appendCapped(seen, p.name), prev.seenPlayers),
                }));
                return ours;
            }
        }
    }
    async function onServerStarted() {
        const max = Number(ctx.settings.maxplayers ?? 8);
        ctx.setState({ maxPlayers: max });
        queryPlayers();
    }
    /** The server's config with its password, written as it starts. */
    async function startConfig() {
        local.password = await joinPassword.value();
        await generate(local.password);
        local.ready = false;
    }
    /** On Linux the game writes its own files under HOME; this keeps them in the server folder. Windows uses Documents, which these don't move. */
    async function profile(directory: string): Promise<Record<string, string>> {
        if (process.platform === "win32") return {};
        const home = path.join(directory, "profile");
        await fs.mkdir(home, { recursive: true });
        return { HOME: home, XDG_DATA_HOME: home };
    }
    /** Downloads the .NET runtime a tModLoader release runs on when this computer lacks it; `installing` hears that it does. */
    async function ensureRuntime(version: string, installing?: () => void): Promise<void> {
        const runtime = tmodloaderReleaseFor(version).runtime;
        if (await packageApi.isInstalled(runtime)) return;
        installing?.();
        await packageApi.download(runtime);
    }
    /** tModLoader runs as `dotnet tModLoader.dll` on the Origami .NET package, without its launch scripts: they fetch .NET at launch. */
    async function launchTmodloader(directory: string, installDir: string, version: string) {
        const release = tmodloaderReleaseFor(version);
        await fs.access(path.join(installDir, TMODLOADER_ENTRYPOINT));
        // restored from another computer's backup, or it was removed
        await ensureRuntime(version, () => ctx.console.say("info", `[Server] Installing the ${release.runtime} runtime tModLoader needs...`));
        const runtime = path.join(await packageApi.getPath(release.runtime), "bin");
        const dotnet = path.join(runtime, process.platform === "win32" ? "dotnet.exe" : "dotnet");
        await fs.access(dotnet, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
        await startConfig();
        const home = await profile(directory);
        const save = path.join(directory, SAVE_DIR); await fs.mkdir(path.join(save, "Mods"), { recursive: true });
        return { message: `Starting tModLoader ${release.version}…`, command: {
            executable: dotnet,
            args: [TMODLOADER_ENTRYPOINT, "-server", "-config", path.join(directory, "serverconfig.txt"), "-nosteam", "-tmlsavedirectory", save, "-noupnp"],
            cwd: installDir,
            // only the packaged runtime; never one installed on the computer
            env: { ...home, DOTNET_ROOT: runtime, DOTNET_MULTILEVEL_LOOKUP: "0", DOTNET_CLI_TELEMETRY_OPTOUT: "1" },
            inputEncoding: consoleInput(process.platform),
        } };
    }
    async function modStore() {
        const saved = ctx.settings;
        if (softwareOf(saved) !== "tmodloader" || !saved.version) throw new Error("Mods need a tModLoader server");
        return new ModStore({ root: await ctx.root(), tmodloaderVersion: String(saved.version), onLine: line => { if (/Downloading|Update|ERROR/i.test(line)) ctx.console.say(/ERROR/.test(line) ? "error" : "info", `[SteamCMD] ${line}`); } });
    }
    /** one mod change at a time per server; the result says whether a running server must restart */
    async function modChange<T>(work: (store: ModStore) => Promise<T>): Promise<{ result: T; restart: boolean }> {
        if (local.modsBusy) throw new Error("Wait for the current mod change to finish");
        local.modsBusy = true;
        try { const result = await work(await modStore()); return { result, restart: ctx.state.serverStatus !== "offline" }; }
        finally { local.modsBusy = false; }
    }
    const SORTS: readonly ModscanSort[] = ["relevance", "subscriptions", "updated"];
    return {
        primaryProcessId: PROC, processIds: [PROC],
        initialState: () => ({ ...initialServerState(), serverSoftware: "vanilla", serverPort: String(DEFAULT_PORT), serverMotd: "" }),
        blocks: async () => {
            const { mergeBlocks, playerEvents, rosterBlocks, runGameCall, worldBlocks } = await import("../../service/blocks");
            // each runs what the Players and Worlds tabs run, by the name Terraria knows the player or world by
            return mergeBlocks({ events: playerEvents() }, rosterBlocks({
                kick: (name) => runGameCall(ctx, "terrariaKick", { name }),
                ban: (name) => runGameCall(ctx, "terrariaBan", { name }),
                unban: (name) => runGameCall(ctx, "terrariaUnban", { name }),
                banned: async () => (await store().bans()).map((ban) => ban.name),
            }), worldBlocks(ctx, {
                list: () => runGameCall(ctx, "terrariaWorlds", undefined),
                play: (name) => runGameCall(ctx, "terrariaWorld", { name, create: false }),
                generation: options.filter((o) => o.scope === "world"),
                createText: "Create world {world}, size {autocreate}, {difficulty}, seed {seed}",
                create: (name, generation) => runGameCall(ctx, "terrariaWorld", { name, create: true, generation }),
                remove: (name) => runGameCall(ctx, "terrariaWorldDelete", { name }),
                file: async (name) => path.join(await ctx.root(), "worlds", `${worldName(name)}.wld`),
                upload: {
                    dir: UPLOAD_DIR,
                    extension: ".wld",
                    inspect: (file) => runGameCall(ctx, "terrariaWorldInspect", { file }),
                    add: (file, name) => runGameCall(ctx, "terrariaWorldImport", { file, name }),
                },
            }, "it generates on the next start"), (await import("./blocks")).terrariaBlocks(ctx), {
                commands: [{
                    id: "install-software",
                    name: "Install Server Software",
                    category: "Server",
                    icon: "deployed_code",
                    description: "Installs vanilla Terraria or tModLoader at a release, as Setup and Versions do, with the .NET runtime tModLoader runs on; the server must be stopped, and keeps the software it was first set up with",
                    text: "Install {software} {version}",
                    inputs: {
                        software: { type: "text", name: "Software", choices: SOFTWARE.map((value) => ({ label: softwareName(value), value })) },
                        version: {
                            type: "text",
                            name: "Version",
                            choices: [
                                ...releases.map((r) => ({ label: `Terraria ${r.version}`, value: r.version })),
                                ...tmodloaderReleases.map((r) => ({ label: `tModLoader ${r.version}`, value: r.version })),
                            ],
                        },
                    },
                    run: async ({ software, version }: { software: string; version: string }) => {
                        await runGameCall(ctx, "terrariaInstall", { software: terrariaSoftware(software), version });
                    },
                }, {
                    id: "set-message-of-the-day",
                    name: "Set Message of the Day",
                    category: "Chat",
                    icon: "campaign",
                    description: "The message players see when they join, as the Overview sets it: a running server takes it at once, except an empty one, which waits for the next start",
                    text: "Set the message of the day to {message}",
                    inputs: { message: { type: "text", name: "Message", optional: true } },
                    run: async ({ message }: { message?: string }) => {
                        await runGameCall(ctx, "terrariaMotd", { motd: message ?? "" });
                    },
                }],
            });
        },
        calls: async () => { const { sharedCalls } = await import("../../service/calls"); return { ...sharedCalls,
            readGameOptions: async ctx => { await loadOptions(); return ctx.state.gameSettings; },
            writeGameOptions: (ctx, { patch }) => exclusive(ctx, local, "Terraria", async () => {
                if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Options patch is required");
                // refused before the password changes
                validateOptions(patch, ctx.settings);
                if (Object.hasOwn(patch, "password")) await joinPassword.set(singleLine(patch.password, "Join password"));
                await ctx.updateSettings((current) => validateOptions(patch, current)); await generate(""); await loadOptions(); return ctx.state.gameSettings;
            }),
            terrariaVersions: () => ({ releases: [...releases], tmodloaderReleases: [...tmodloaderReleases], host: hostFor("vanilla"), hosts: { vanilla: hostFor("vanilla"), tmodloader: hostFor("tmodloader") } }),
            terrariaInstall: (ctx, { software: rawSoftware, version }) => exclusive(ctx, local, "Terraria", async () => {
                const software = terrariaSoftware(rawSoftware ?? "vanilla");
                // a host or release this computer can't install is refused before anything downloads
                host(software); archiveFor(software, version);
                const previous = ctx.settings;
                // a world made by one can be unreadable to the other; a new server keeps them apart
                if (previous.configured && softwareOf(previous) !== software) throw new Error(`This server runs ${softwareName(softwareOf(previous))}. Create a new server for ${softwareName(software)}.`);
                if (previous.version && previous.version !== version) throw new Error("Back up and retain the old server before changing Terraria world formats");
                // the page has usually fetched it already, to show its download; Blocks hasn't
                if (software === "tmodloader") await ensureRuntime(version);
                await install(ctx, software, version);
                await ctx.updateSettings({ software, version, configured: true });
                await generate(""); await loadOptions(); return true;
            }),
            terrariaWorlds: async () => listWorlds(path.join(await ctx.root(), "worlds"), worldName(ctx.settings.world ?? "World")),
            terrariaWorld: (ctx, { name, create, generation }) => exclusive(ctx, local, "Terraria", async () => {
                const nameChecked = worldName(name);
                const file = path.join(await ctx.root(), "worlds", `${nameChecked}.wld`);
                const found = await exists(file);
                if (create ? found : !found) throw new Error(create ? "This world already exists; select it instead" : "The selected .wld world does not exist");
                const generated = create && generation !== undefined;
                // a new world's size, difficulty and seed; Terraria reads them on the start that creates it
                if (generated && (!generation || typeof generation !== "object" || Object.keys(generation).some(k => !WORLD_GENERATION.includes(k)))) throw new Error(`New world settings are ${WORLD_GENERATION.join(", ")}`);
                await ctx.updateSettings((current) => ({ ...(generated ? validateOptions(generation, current) : current), world: nameChecked }));
                await generate(""); await loadOptions(); return true;
            }),
            terrariaWorldDelete: (ctx, { name }) => exclusive(ctx, local, "Terraria", async () => { await trashWorld(await ctx.root(), name); return true; }),
            terrariaWorldInspect: async (_ctx, { file }) => inspectUpload(await ctx.root(), file),
            terrariaWorldImport: async (_ctx, { file, name }) => { await importUpload(await ctx.root(), file, name); return true; },
            terrariaWorldDiscard: async (_ctx, { file }) => { await discardUpload(await ctx.root(), file); return true; },
            terrariaMods: async ctx => ({ mods: await (await modStore()).list(), tmodloader: String(ctx.settings.version) }),
            terrariaModSearch: async (_ctx, { query, sort }) => {
                if (typeof query !== "string") throw new Error("Search text is required");
                if (sort !== undefined && !SORTS.includes(sort)) throw new Error(`Sort is one of ${SORTS.join(", ")}`);
                return searchWorkshop("tmodloader", query, { sort });
            },
            terrariaModItems: async (_ctx, { ids }) => {
                if (!Array.isArray(ids)) throw new Error("Workshop ids are required");
                return workshopItems("tmodloader", ids);
            },
            terrariaModInstall: (ctx, { id, dependencies }) => modChange(store => {
                if (typeof id !== "string") throw new Error("A Workshop id is required");
                if (dependencies !== undefined && (!Array.isArray(dependencies) || dependencies.some(d => typeof d !== "string"))) throw new Error("Dependencies are Workshop ids");
                return store.install(id, dependencies ?? []);
            }),
            terrariaModUpdates: ctx => modChange(store => store.update()),
            terrariaModRemove: (ctx, { file }) => modChange(store => store.remove(file)),
            terrariaModUpload: (ctx, { stage }) => modChange(async store => ({ added: await store.upload(path.join(await ctx.root(), addonStageDir(stage))) })),
            discardAddonUpload: async (_ctx, { stage }) => { await fs.rm(path.join(await ctx.root(), addonStageDir(stage)), { recursive: true, force: true }); return true; },
            terrariaPlayers: async () => ({ seen: await store().seen(), bans: await store().bans() }),
            terrariaKick: async (ctx, { name }) => {
                const online = onlineName(playerName(name));
                if (!online) throw new Error(`${name} is not online`);
                await ctx.process.write(PROC, `kick ${online}\n`);
                return true;
            },
            terrariaBan: async (ctx, { name }) => {
                const checked = playerName(name);
                const online = onlineName(checked);
                // an online ban kicks them and records their address itself
                if (online) await ctx.process.write(PROC, `ban ${online}\n`);
                else await store().banOffline(checked);
                return true;
            },
            // Terraria re-reads banlist.txt on every connection, so an unban applies at once
            terrariaUnban: async (_ctx, { name }) => { await store().unban(playerName(name)); return true; },
            terrariaMotd: async (ctx, { motd }) => {
                if (local.busy) throw new Error("Wait for the Terraria operation to finish");
                const status = ctx.state.serverStatus;
                if (status !== "online" && status !== "offline") throw new Error("Wait for Terraria to finish starting or stopping");
                await ctx.updateSettings((current) => validateOptions({ motd }, current));
                // a running server takes the new message at once; its console has
                // no way to clear one, so an empty message waits for the next start
                let appliesOnRestart = false;
                if (status === "offline") await generate("");
                else if (motd) await ctx.process.write(PROC, `motd ${motd}\n`);
                else appliesOnRestart = true;
                await loadOptions();
                return { appliesOnRestart };
            },
        }; },
        loadOptions,
        async initialize(running) {
            local.password = await joinPassword.value();
            local.store = new PlayerStore(await ctx.root());
            // reattaching to a running server: learn who is on it
            if (running) await onServerStarted();
            if (!running) {
                for (const directory of installDirectories()) await recoverRelease(path.join(await ctx.root(), "install", directory));
                await generate("");
            }
        },
        async beforeRemove() { if (local.busy) throw new Error("Wait for Terraria's current operation"); },
        async dispose() {},
        async prepareLaunch() {
            const saved = ctx.settings; const software = softwareOf(saved);
            host(software);
            const release = archiveFor(software, String(saved.version));
            const directory = await ctx.root(); const installDir = path.join(directory, "install", release.directory);
            const record = JSON.parse(await fs.readFile(path.join(installDir, "manifest.json"), "utf8"));
            if ((record.software ?? "vanilla") !== software || record.sha256 !== release.sha256 || record.os !== process.platform || record.arch !== process.arch) throw new Error(`${softwareName(software)} install manifest does not match this release and host; reinstall`);
            if (software === "tmodloader") return launchTmodloader(directory, installDir, String(saved.version));
            const executable = path.join(installDir, entrypoint(process.platform));
            await fs.access(executable, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
            if (process.platform === "win32") await provideWindowsRuntime(XNA_4, path.dirname(executable));
            await startConfig();
            const bin = path.dirname(executable);
            // Linux's server is Mono, bundled beside it
            const mono: Record<string, string> = process.platform === "linux" ? { LD_LIBRARY_PATH: path.join(bin, "lib64"), MONO_CONFIG: path.join(bin, "monoconfig") } : {};
            return {
                message: `Starting Terraria ${release.version}…`,
                command: { executable, args: ["-config", path.join(directory, "serverconfig.txt"), "-noupnp"], cwd: bin, env: { ...await profile(directory), ...mono }, inputEncoding: consoleInput(process.platform) },
            };
        },
        // the password is in serverconfig.txt only while the server runs: the
        // stopped folder (which backups copy) gets the config without it. A stop
        // takes it out before the exit (the server read it at start); afterStop
        // covers every other way the process ends.
        afterStop: () => generate(""),
        isMutating: () => local.busy || local.modsBusy,
        readiness: { timeoutMs: 300_000, async probe() {
            if (!local.ready) return false;
            return new Promise((resolve, reject) => {
                const socket = net.connect({ host: "127.0.0.1", port: ctx.runPort("terraria", Number(ctx.state.serverPort)) });
                socket.setTimeout(1000); socket.once("connect", () => {
                    // Terraria prints the check as "127.0.0.1:<port> is connecting..."; that line is ours, not a player's
                    local.probes = [...local.probes, `127.0.0.1:${socket.localPort}`].slice(-16);
                    socket.destroy(); resolve(true);
                });
                socket.once("error", err => { socket.destroy(); if ((err as NodeJS.ErrnoException).code === "ECONNREFUSED") resolve(false); else reject(new Error(`Terraria listener probe failed: ${err.message}`)); });
                socket.once("timeout", () => { socket.destroy(); reject(new Error("Terraria listener probe timed out")); });
            });
        } },
        saveWorld: save,
        stopTimeoutMs: 120_000, stopEntry: "exit", async stop() {
            // a failed rewrite is shown, never a reason to keep the server running; afterStop tries again
            await generate("").catch(err => report(ctx, "Could not take the join password out of serverconfig.txt", err));
            await ctx.process.write(PROC, "exit\n");
        },
        commandLine(command) { const line = singleLine(command, "Command").trim(); if (/^(password|exit-nosave)\b/i.test(line)) throw new Error("Use Options for the password and Stop for a saved shutdown"); return `${line}\n`; },
        sendChat: (message) => ctx.process.write(PROC, `say ${singleLine(message, "Message")}\n`),
        observePartialLine(line) {
            const prompt = /^: $/.test(line);
            if (prompt && !local.partialPrompt) { local.prompts++; local.ready = true; }
            local.partialPrompt = prompt;
        },
        observeLine(raw) {
            const line = redact(raw, [local.password]);
            if (/Server started|Listening on port/i.test(line)) local.ready = true;
            local.partialPrompt = false;
            if (stripPrompt(line) === "Server started") void onServerStarted().catch(err => report(ctx, "Could not read Terraria's player limit", err));
            const event = parseConsoleLine(line);
            if (event && observePlayers(event)) return;
            // the console's ": " prompt rides on the next line it prints; blank lines say nothing
            const shown = stripPrompt(line).trimEnd();
            const probe = /^(\S+) is connecting\.\.\.$/.exec(shown)?.[1];
            if (probe && local.probes.includes(probe)) { local.probes = local.probes.filter((p) => p !== probe); return; }
            if (shown) ctx.console.push(shown, isError(shown));
        },
        async assertFileAccess(file, write) {
            if (write && typeof file === "string" && file.startsWith(`${SAVE_DIR}/Mods/`) && local.modsBusy) throw new Error("Wait for the mod change to finish");
            if (typeof file !== "string") throw new Error("Choose a file");
            if (file === "serverconfig.txt") throw new Error("Use Options for generated serverconfig.txt (contains vault credentials while running)");
            if (write && (file.startsWith("install/") || file.startsWith(".terraria-"))) throw new Error("Installed Terraria files are managed by Versions");
            if (write && (local.busy || ctx.state.serverStatus !== "offline")) throw new Error("Stop Terraria before editing its files");
        },
        portNames: ["terraria"],
        async *ports() {
            const saved = ctx.settings;
            yield settingPort({ name: "terraria", label: "Terraria", protocol: "tcp", key: "port", fallback: DEFAULT_PORT }, saved);
        },
        backup: offlineBackup(ctx, {
            name: "Terraria", processId: PROC, flag: () => local,
            announce: () => ctx.process.write(PROC, "say Server stopping for backup or restore.\n"),
            save, clean: () => generate(""),
            // Terraria saves again as it exits; an unchanged world means that save failed
            exitStamp: worldStamp,
        }),
    };
}
