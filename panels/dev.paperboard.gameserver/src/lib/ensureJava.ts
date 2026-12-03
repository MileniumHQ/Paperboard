import type { ComputerApis, PackageProgress } from "@mileniumhq/paperapi";

/** how much of how much has downloaded, when the download says */
export interface DownloadedBytes {
    done: number;
    total: number;
}

export interface JavaInstallStages {
    onDownload?: (percent: number, bytes?: DownloadedBytes) => void;
    onExtract?: (percent: number) => void;
}

// Installs a Java runtime package when missing on the server's computer, reporting staged progress
// exactly like onboarding. Returns whether a download happened. Throws on
// failure; callers own their loader terminal states.
export async function ensureJavaRuntime(
    packages: ComputerApis["packages"],
    javaPkg: string,
    stages?: JavaInstallStages,
): Promise<{ downloaded: boolean }> {
    const present = await packages.isInstalled(javaPkg);
    if (present) return { downloaded: false };
    await packages.download(javaPkg, (progress: PackageProgress) => {
        if (progress.stage === "downloading") {
            const bytes = progress.bytesLoaded !== undefined && progress.bytesTotal
                ? { done: progress.bytesLoaded, total: progress.bytesTotal }
                : undefined;
            stages?.onDownload?.(progress.percent, bytes);
        } else if (progress.stage === "extracting") {
            stages?.onExtract?.(progress.percent);
        }
    });
    return { downloaded: true };
}
