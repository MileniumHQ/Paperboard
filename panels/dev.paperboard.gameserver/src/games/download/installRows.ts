import { createSignal } from "solid-js";
import type { LoaderStatus } from "@mileniumhq/paperui";
import type { InstallLoaderItem } from "../../components/InstallLoaders";
import type { DownloadedBytes } from "../../lib/ensureJava";
import { useServer } from "../../lib/server";
import { createInstallFlow } from "../installFlow";
import { softwareOf, type DownloadGame } from "./types";
import { t } from "../../lang";

/**
 * An own-download game's install as setup and Versions show it: what the
 * release needs on the computer first, when it needs something, then the
 * download, which reports its own progress, and unpacking after it.
 * run() resolves true once installed.
 */
export function createDownloadInstall<S extends string>(game: DownloadGame<S>) {
    const server = useServer();
    const { installProgress, patch } = server;
    const flow = createInstallFlow();
    const { error, installed, running } = flow;
    const [needsPercent, setNeedsPercent] = createSignal(0);
    const [needsReady, setNeedsReady] = createSignal(false);
    // the prerequisite's download, until unpacking takes over its row
    const [needsBytes, setNeedsBytes] = createSignal<DownloadedBytes | undefined>();

    const run = (software: S, version: string): Promise<boolean> =>
        flow.run(async () => {
            // a previous install's last stage is not this one's: until the
            // service starts this download, the rows wait instead of showing
            // it done (a push brings only a stage that changed)
            patch({ installProgress: null });
            setNeedsReady(false);
            setNeedsPercent(0);
            setNeedsBytes(undefined);
            const needs = game.prerequisite?.(server, software, version);
            if (needs) {
                await needs.run((percent, bytes) => {
                    setNeedsPercent(percent);
                    setNeedsBytes(bytes);
                });
                setNeedsReady(true);
            }
            await game.install(server, software, version);
        });

    const stage = () => installProgress()?.stage;
    const downloaded = () => installed() || stage() === "installing" || stage() === "completed";
    const needsStatus = (): LoaderStatus => (needsReady() ? "success" : error() ? "error" : running() ? "loading" : "waiting");
    const downloadStatus = (hasNeeds: boolean) => (): LoaderStatus => {
        if (hasNeeds && !needsReady()) return "waiting";
        return error() && !downloaded() ? "error" : downloaded() ? "success" : stage() ? "loading" : "waiting";
    };
    const setupStatus = (): LoaderStatus => (error() && downloaded() ? "error" : installed() ? "success" : downloaded() ? "indeterminate" : "waiting");

    const rows = (software: S, version: string): InstallLoaderItem[] => {
        const needs = game.prerequisite?.(server, software, version) ?? null;
        const name = softwareOf(game, software).name;
        const download = downloadStatus(needs !== null);
        return [
            ...(needs
                ? [{ label: needs.label, done: needs.done, percent: () => (needsReady() ? 100 : needsPercent()), bytes: () => (needsStatus() === "loading" ? needsBytes() : undefined), status: needsStatus }]
                : []),
            {
                label: t("games.download.install.downloading", { name, version }),
                done: t("games.download.install.downloaded", { name, version }),
                percent: () => (downloaded() ? 100 : installProgress()?.percent ?? 0),
                bytes: () => (download() === "loading" && stage() === "downloading" ? installProgress()?.bytes : undefined),
                status: download,
            },
            { label: t("games.download.install.settingUp"), done: t("games.download.install.setUp"), percent: () => (installed() ? 100 : 0), status: setupStatus },
        ];
    };

    return { error, installed, running, run, rows, finished: flow.finished, reset: flow.reset };
}
