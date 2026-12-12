import type { Server } from "../../service/server";
import { minecraftSoftware } from "./index";
import { packages as packageApi, system } from "../../service/api";
import { PANEL_ID } from "../../service/types";
import { heapFit } from "../../service/memory";
import { SOFTWARE_NAMES } from "../../lib/software";
import { isWindowsTarget } from "../../lib/platform";
import { currentInstall } from "../../software/installRecord";
import * as nodeFs from "node:fs/promises";
import * as os from "node:os";
import { javaLaunchArgs, launchEntryFile } from "../../software/launch";
import { isSupportedMcVersion, MIN_SUPPORTED_MC_VERSION } from "../../lib/versionProfile";
import { javaBinaryPath } from "./java";
import { minecraft } from "./index";
import type { PreparedLaunch } from "../serviceTypes";
import { unlessMissing } from "../../service/failures";
import { livePortDeps } from "../../service/portDeps";
import { JAVA_PORT_NAME } from "../../core/portNames";
import { readJavaPort } from "./ports";
import { t } from "../../lang";

export async function prepareLaunch(ctx: Server): Promise<PreparedLaunch> {
    const saved = ctx.settings;
    let version = ctx.state.serverVersion;
    if (!version && typeof saved?.version === "string" && saved.version) {
        version = saved.version;
        ctx.setState({ serverVersion: version });
    }

    if (version && !isSupportedMcVersion(version)) {
        throw new Error(
            t("games.minecraft.launch.belowMinimum", { version, minimum: MIN_SUPPORTED_MC_VERSION }),
        );
    }

    const javaPkg = minecraft.describe({ software: minecraftSoftware(ctx.state.serverSoftware), version }).packages[0]?.id;
    if (!javaPkg) {
        throw new Error(
            t("games.minecraft.launch.noVersion", { version: JSON.stringify(version) }),
        );
    }
    if (!(await packageApi.isInstalled(javaPkg))) {
        // restored from another computer's backup, or its Java was removed
        ctx.console.say("info", t("games.minecraft.launch.installingJava", { version }));
        await packageApi.download(javaPkg);
    }

    const javaPath = await packageApi.getPath(javaPkg);
    const serverDir = await ctx.root();
    const targetOs = (await system.getInfo()).os;
    const isWin = isWindowsTarget(serverDir, targetOs);
    // launch what the last install recorded; a pre-record install is a
    // plain server.jar
    const { launch } = currentInstall(saved);
    const entry = launchEntryFile(launch, isWin);
    const softwareName = SOFTWARE_NAMES[minecraftSoftware(ctx.state.serverSoftware)];
    // fail here instead of a confusing "unable to access jarfile" exit
    if (!(await ctx.files.exists(entry, PANEL_ID))) {
        throw new Error(
            t("games.minecraft.launch.entryMissing", { entry, software: softwareName, version: version || "" }),
        );
    }
    console.log(
        `[Service:Lifecycle] starting in ${serverDir} (${entry} present) using ${javaPkg}...`,
    );
    const javaBin = javaBinaryPath(javaPath, isWin);
    // the heap is set aside whole as Java starts (-Xms = -Xmx)
    const fit = heapFit(ctx.state.ramAllocation, os.totalmem());
    if (fit && "refuse" in fit) throw new Error(fit.refuse);
    if (fit) ctx.console.say("warn", fit.warn);

    // a Java port that was taken moves for this run only: server.properties keeps the chosen one
    const port = ctx.runPorts.get(JAVA_PORT_NAME);
    const moved = port !== undefined && port !== (await readJavaPort(livePortDeps(ctx))) ? ["--port", String(port)] : [];
    return {
        command: {
            executable: javaBin,
            args: [...javaLaunchArgs(launch, { ramGb: ctx.state.ramAllocation, javaMajor: javaMajorOf(javaPkg), hugePages: targetOs.toLowerCase() === "linux" && (await transparentHugePages()) }, isWin), ...moved],
            cwd: serverDir,
            env: { JAVA_HOME: javaPath },
        },
        message: version ? t("games.minecraft.launch.startingVersion", { software: softwareName, version, java: javaPkg }) : t("games.minecraft.launch.startingNoVersion", { software: softwareName, java: javaPkg }),
    };
}

/** The major version in a Java package id: "java-21" is 21. */
export function javaMajorOf(javaPkg: string): number {
    const major = Number(/^java-(\d+)$/.exec(javaPkg)?.[1]);
    if (!major) throw new Error(`"${javaPkg}" is not a Java runtime package`);
    return major;
}

/** Whether Linux lets the JVM back its heap with transparent huge pages; a kernel without them has no file to read. */
export async function transparentHugePages(file = "/sys/kernel/mm/transparent_hugepage/enabled"): Promise<boolean> {
    // "always [madvise] never": the bracketed mode is the current one
    return /\[(always|madvise)\]/.test(await unlessMissing(nodeFs.readFile(file, "utf8"), ""));
}
