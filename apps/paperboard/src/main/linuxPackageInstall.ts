import * as fs from "fs";
import * as path from "path";
import { errorCode } from "@mileniumhq/paperapi/errors";
import { t } from "../shared/lang";

// What a Linux install that is not an AppImage needs to offer an update: the
// feed for its arch, and, for a deb or rpm Paperboard published, that package
// on the "latest" alias. Both are paths under the Updates endpoint, which is
// read at each check. electron-builder writes resources/package-type into
// the deb and rpm it builds; any other install (pacman, a distro package, an
// unpacked build) has no file of ours to download, so `download` is null.
export interface LinuxPackageInstall {
    /** the feed's file name */
    feed: string;
    /** the package's path */
    download: string | null;
    /** the package Paperboard published that this install came from */
    packageType: "deb" | "rpm" | null;
}

export function linuxPackageInstall(resourcesPath: string, arch: string): LinuxPackageInstall {
    if (arch !== "x64" && arch !== "arm64") throw new Error(t("appUpdater.notBuiltLinux", { arch }));
    const feed = arch === "arm64" ? "latest-linux-arm64.yml" : "latest-linux.yml";
    let packageType: string;
    try {
        packageType = fs.readFileSync(path.join(resourcesPath, "package-type"), "utf8").trim();
    } catch (err) {
        if (errorCode(err) === "ENOENT") return { feed, download: null, packageType: null };
        throw err;
    }
    const ours = packageType === "deb" || packageType === "rpm" ? packageType : null;
    const download = ours ? `latest/paperboard-linux-${arch}.${ours}` : null;
    return { feed, download, packageType: ours };
}
