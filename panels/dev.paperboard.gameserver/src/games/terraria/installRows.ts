import { createSignal } from "solid-js";
import type { LoaderStatus } from "@mileniumhq/paperui";
import type { InstallLoaderItem } from "../../components/InstallLoaders";
import { useServer } from "../../lib/server";
import { ensureJavaRuntime, type DownloadedBytes } from "../../lib/ensureJava";
import { createInstallFlow } from "../installFlow";
import { softwareName, tmodloaderReleaseFor, type TerrariaSoftware } from "./catalog";

/**
 * A Terraria install as Setup and Versions show it: tModLoader first gets the
 * .NET runtime it runs on, then the download reports its own progress and
 * unpacking follows it. run() resolves true once installed.
 */
export function createTerrariaInstall() {
    const { calls, installProgress, patch, computer } = useServer();
    const flow = createInstallFlow();
    const { error, installed, running } = flow;
    const [runtimePercent, setRuntimePercent] = createSignal(0);
    const [runtimeReady, setRuntimeReady] = createSignal(false);
    // the runtime's download, until unpacking takes over the row
    const [runtimeBytes, setRuntimeBytes] = createSignal<DownloadedBytes | undefined>();

    const run = (software: TerrariaSoftware, version: string): Promise<boolean> =>
        flow.run(async () => {
            // a previous install's last stage is not this one's: until the
            // service starts this download, the rows wait instead of showing
            // it done (a push brings only a stage that changed)
            patch({ installProgress: null });
            setRuntimeReady(false);
            setRuntimePercent(0);
            setRuntimeBytes(undefined);
            if (software === "tmodloader") {
                // the same package ensure Minecraft's Java uses: download, then unpack
                await ensureJavaRuntime(computer.packages, tmodloaderReleaseFor(version).runtime, {
                    onDownload: (percent, bytes) => {
                        setRuntimePercent(percent * 0.9);
                        setRuntimeBytes(bytes);
                    },
                    onExtract: (percent) => {
                        setRuntimePercent(90 + percent * 0.1);
                        setRuntimeBytes(undefined);
                    },
                });
                setRuntimeReady(true);
            }
            await calls.terrariaInstall({ software, version });
        });

    const stage = () => installProgress()?.stage;
    const downloaded = () => installed() || stage() === "completed";
    const runtimeStatus = (): LoaderStatus =>
        runtimeReady() ? "success" : error() ? "error" : running() ? "loading" : "waiting";
    const downloadStatus = (software: TerrariaSoftware) => (): LoaderStatus => {
        if (software === "tmodloader" && !runtimeReady()) return "waiting";
        return error() && !downloaded() ? "error" : downloaded() ? "success" : stage() ? "loading" : "waiting";
    };
    const downloadBytes = () => (stage() === "downloading" ? installProgress()?.bytes : undefined);
    const setupStatus = (): LoaderStatus =>
        error() && downloaded() ? "error" : installed() ? "success" : downloaded() ? "indeterminate" : "waiting";

    const rows = (software: TerrariaSoftware, version: string): InstallLoaderItem[] => [
        ...(software === "tmodloader"
            ? [{ label: `Installing the .NET ${tmodloaderReleaseFor(version).runtime.replace(/^dotnet-/, "")} runtime`, done: `Installed the .NET ${tmodloaderReleaseFor(version).runtime.replace(/^dotnet-/, "")} runtime`, percent: () => (runtimeReady() ? 100 : runtimePercent()), bytes: () => (runtimeStatus() === "loading" ? runtimeBytes() : undefined), status: runtimeStatus }]
            : []),
        {
            label: `Downloading ${software === "tmodloader" ? softwareName(software) : "Terraria"} ${version}`,
            done: `Downloaded ${software === "tmodloader" ? softwareName(software) : "Terraria"} ${version}`,
            percent: () => (downloaded() ? 100 : installProgress()?.percent ?? 0),
            bytes: () => (downloadStatus(software)() === "loading" ? downloadBytes() : undefined),
            status: downloadStatus(software),
        },
        { label: "Setting up the server", done: "Set up the server", percent: () => (installed() ? 100 : 0), status: setupStatus },
    ];

    return { error, installed, running, run, rows, reset: flow.reset };
}
