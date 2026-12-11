import { createEffect, createSignal, on } from "solid-js";
import type { LoaderStatus } from "@mileniumhq/paperui";
import type { InstallOutcome } from "../games/minecraft/softwareInstall";
import { providerFor } from "../games/minecraft/providers";
import { SOFTWARE_NAMES, getRequiredJavaVersion, type ServerSoftwareType } from "./software";
import { ensureJavaRuntime, type DownloadedBytes } from "./ensureJava";
import { useServer } from "./server";
import type { InstallLoaderItem } from "../components/InstallLoaders";
import { t } from "../lang";

type Row = { percent: () => number; setPercent: (v: number) => void; status: () => LoaderStatus; setStatus: (v: LoaderStatus) => void };

function row(): Row {
    const [percent, setPercent] = createSignal(0);
    const [status, setStatus] = createSignal<LoaderStatus>("waiting");
    return { percent, setPercent, status, setStatus };
}

/**
 * The install rows shared by onboarding and the Versions tab, and the one
 * way the UI installs a server: Java with staged progress here, then the
 * service's install-server-version action, whose download and installer
 * progress arrives through service state.
 */
export function createInstallRun() {
    const { calls, installProgress, patch, computer } = useServer();
    const javaDownload = row();
    const javaExtract = row();
    const download = row();
    const installer = row();
    const [active, setActive] = createSignal(false);
    const [javaBytes, setJavaBytes] = createSignal<DownloadedBytes | undefined>();
    const jarBytes = () => (active() && installProgress()?.stage === "downloading" ? installProgress()?.bytes : undefined);

    // map the service's published progress while this run owns it;
    // terminal failure stays with run()'s catch
    createEffect(on([active, installProgress], ([owned, progress]) => {
        if (!owned || !progress) return;
        switch (progress.stage) {
            case "downloading":
            case "verifying":
                download.setStatus("loading");
                download.setPercent(progress.percent);
                break;
            case "installing":
                download.setStatus("success");
                download.setPercent(100);
                installer.setStatus("indeterminate");
                break;
            case "completed":
                download.setStatus("success");
                download.setPercent(100);
                installer.setStatus("success");
                installer.setPercent(100);
                break;
        }
    }));

    const reset = () => {
        javaDownload.setPercent(0);
        javaDownload.setStatus("loading");
        setJavaBytes(undefined);
        for (const r of [javaExtract, download, installer]) {
            r.setPercent(0);
            r.setStatus("waiting");
        }
    };

    const rows = (software: ServerSoftwareType): InstallLoaderItem[] => {
        const name = SOFTWARE_NAMES[software];
        const items: InstallLoaderItem[] = [
            { label: t("lib.installRun.downloadingJava"), done: t("lib.installRun.downloadedJava"), bytes: () => (javaDownload.status() === "loading" ? javaBytes() : undefined), percent: javaDownload.percent, status: javaDownload.status },
            { label: t("lib.installRun.installingJava"), done: t("lib.installRun.installedJava"), percent: javaExtract.percent, status: javaExtract.status },
            { label: t("lib.installRun.downloadingSoftware", { name }), done: t("lib.installRun.downloadedSoftware", { name }), bytes: () => (download.status() === "loading" ? jarBytes() : undefined), percent: download.percent, status: download.status },
        ];
        if (providerFor(software).install.type === "installer") {
            items.push({ label: t("lib.installRun.installingSoftware", { name }), done: t("lib.installRun.installedSoftware", { name }), percent: installer.percent, status: installer.status });
        }
        return items;
    };

    const run = async (software: ServerSoftwareType, version: string): Promise<InstallOutcome> => {
        const javaPkg = getRequiredJavaVersion(version);
        if (!javaPkg) throw new Error(t("lib.installRun.noJava", { version }));
        reset();
        // clear a previous run's terminal state before the effect reads it
        patch({ installProgress: null });
        setActive(true);
        try {
            try {
                await ensureJavaRuntime(computer.packages, javaPkg, {
                    onDownload: (percent, bytes) => {
                        javaDownload.setStatus("loading");
                        javaDownload.setPercent(percent);
                        setJavaBytes(bytes);
                    },
                    onExtract: (percent) => {
                        javaDownload.setStatus("success");
                        javaDownload.setPercent(100);
                        javaExtract.setStatus("loading");
                        javaExtract.setPercent(percent);
                    },
                });
            } catch (err) {
                if (javaDownload.status() === "success") javaExtract.setStatus("error");
                else javaDownload.setStatus("error");
                throw err;
            }
            javaDownload.setStatus("success");
            javaDownload.setPercent(100);
            javaExtract.setStatus("success");
            javaExtract.setPercent(100);

            download.setStatus("loading");
            try {
                // a jar download plus a Forge or NeoForge installer takes minutes:
                // the contract waits it out, and the service's progress shows it is alive
                const outcome = await calls.installServerVersion({ software, version });
                download.setStatus("success");
                download.setPercent(100);
                installer.setStatus("success");
                installer.setPercent(100);
                return outcome;
            } catch (err) {
                if (installer.status() === "indeterminate") installer.setStatus("error");
                else download.setStatus("error");
                throw err;
            }
        } finally {
            setActive(false);
        }
    };

    return { rows, run };
}
