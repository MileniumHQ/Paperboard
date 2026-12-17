// Standalone PaperCrane daemon entrypoint: `bun build --compile
// apps/daemon/src/main.ts` is the headless binary for remote machines.
//
// Two artifacts, one source tree. The Electron shell embeds the daemon via
// startPaperCraneServer() from ./index and never imports this file; the
// compiled binary starts here, behind an import.meta.main gate. Importing
// ./index has no autostart side effects in any host, so a GUI import can
// never shadow the embedded daemon and a test import can never boot a server.
import { fileURLToPath, pathToFileURL } from "url";
import { startPaperCraneServer } from "./index";
import { CliHandledExit, CliUsageError, EXIT, parseCli } from "./cli/cli";
import * as fs from "fs";
import * as path from "path";
import { setSupervisorBinary } from "./workloads/supervisorBinary";
import { getLocalDir, getPaperboardDir } from "./core/paths";
import { keptLanguage, systemLanguages } from "./core/language";
import { languageFor, setLanguage, type Language } from "@mileniumhq/paperapi/strings";
import { logger } from "./core/logger";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { isRecord } from "./core/storage";

// clean one-line startup failures instead of raw stacks
function fatalCliError(err: unknown): never {
    const msg = errorMessage(err);
    const code = errorCode(err);
    const port = isRecord(err) ? err.port : undefined;
    if (code === "EADDRINUSE" && typeof port === "number") {
        // the daemon's own message names the port and the way out
        console.error(`[Paperboard Server] ${msg}`);
    } else if (code === "EADDRINUSE") {
        console.error(`[Paperboard Server] Port is already in use. Another Paperboard Server may be running, or pass --port <n>.`);
    } else if (/EACCES|EPERM|permission/i.test(msg)) {
        console.error(`[Paperboard Server] Cannot start: ${msg}`);
        console.error(`[Paperboard Server] Check the data directory is writable (PAPERBOARD_DIR=${getPaperboardDir()}).`);
    } else {
        console.error(`[Paperboard Server] Failed to start: ${msg}`);
    }
    process.exit(EXIT.FAILURE);
}

// a command that finishes (status, pair, the service commands): its
// failure is the message alone, then exit 1
async function finish(command: () => Promise<number>): Promise<void> {
    let code: number;
    try {
        code = await command();
    } catch (err) {
        console.error((err as Error)?.message || String(err));
        code = EXIT.FAILURE;
    }
    process.exit(code);
}

// The workload supervisor this server starts (supervisorBinary.ts). The
// compiled binary carries it inside itself (`bun build --compile` is given
// the file); run from source, it is the one scripts/build/supervisor.ts built.
async function readSupervisor(): Promise<Uint8Array> {
    const embedded = ((globalThis as { Bun?: { embeddedFiles?: Array<Blob & { name: string }> } }).Bun?.embeddedFiles ?? [])
        .find((file) => file.name.startsWith("paperboard-supervisor"));
    if (embedded) return new Uint8Array(await embedded.arrayBuffer());
    const built = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "resources", "supervisor", `${process.platform}-${process.arch}`,
        process.platform === "win32" ? "paperboard-supervisor.exe" : "paperboard-supervisor");
    try {
        return await fs.promises.readFile(built);
    } catch (err) {
        if (errorCode(err) !== "ENOENT") throw err;
        throw new Error("This Paperboard Server was built without its workload supervisor, so it cannot start anything. Build it with `bun scripts/build/supervisor.ts`, and compile the server with the built file beside main.ts.");
    }
}

/** The language the app last said here (core/language.ts); the system's when what it kept can't be read, which the log says. */
function startLanguage(): Language {
    try {
        return keptLanguage(getLocalDir());
    } catch (err) {
        // quiet: the next app to connect says its language again, and that write replaces the file
        logger.error("[language] the kept language can't be read; the system's shows:", err);
        return languageFor(systemLanguages());
    }
}

async function main(): Promise<void> {
    setSupervisorBinary(readSupervisor);
    // a wrong command line was printed with its usage; nothing starts
    let command;
    try {
        command = parseCli(process.argv);
    } catch (err) {
        if (err instanceof CliHandledExit || err instanceof CliUsageError) process.exit(err.exitCode);
        throw err;
    }
    // a panel's service is started with its language (PAPERBOARD_LANGUAGE)
    if (command.kind !== "panel-service") setLanguage(startLanguage());
    switch (command.kind) {
        // Compiled-binary service mode: the daemon re-invokes itself to run
        // an installed panel's service module in its own process, so a
        // remote needs no separate Node/Bun. The parent daemon owns this
        // child (kill by PID). No server is started here; the service opens
        // its own socket and exits when the daemon stops it.
        case "panel-service":
            await import(pathToFileURL(command.module).href);
            return;
        case "status": {
            const { runStatus } = await import("./cli/localControl");
            return finish(() => runStatus(command.json));
        }
        case "identify": {
            const { runIdentify } = await import("./cli/identify");
            return finish(() => runIdentify(command.json));
        }
        case "pair": {
            const { runPair } = await import("./cli/localControl");
            return finish(() => runPair(command.json));
        }
        case "closeall": {
            const { runCloseAll } = await import("./cli/localControl");
            return finish(() => runCloseAll(command.json));
        }
        case "mcp": {
            const { runMcp } = await import("./cli/mcp");
            return finish(() => runMcp());
        }
        case "cloud-link": {
            const { runCloudLink } = await import("./cli/cloudLink");
            return finish(() => runCloudLink(command, process.env));
        }
        case "install-service": {
            const { installService } = await import("./cli/serviceInstall");
            return finish(() => installService(command));
        }
        case "uninstall-service": {
            const { uninstallService } = await import("./cli/serviceInstall");
            return finish(() => uninstallService(command.target));
        }
        case "serve":
            await startPaperCraneServer(command.options);
            return;
    }
}

const isMainEntry = (import.meta as unknown as { main?: boolean }).main;
if (isMainEntry === true && !(process as { versions?: { electron?: string } }).versions?.electron) {
    main().catch(fatalCliError);
}
