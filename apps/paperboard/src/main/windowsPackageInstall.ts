import * as fs from "fs";
import * as path from "path";
import { t } from "../shared/lang";

// Paperboard's installer writes "Uninstall Paperboard.exe" beside the app; the
// MSI, which an administrator deploys and versions, does not. electron-updater
// can only replace an installer install, and would put a second, per-user
// copy beside an MSI one, so an install without the uninstaller only learns
// that a new version is out: its administrator installs it.
/** The feed's file name under the Updates endpoint, for an MSI install; null for any other. */
export function windowsMsiInstall(installDir: string, arch: string): { feed: string } | null {
    if (fs.existsSync(path.join(installDir, "Uninstall Paperboard.exe"))) return null;
    if (arch !== "x64") throw new Error(t("appUpdater.notBuiltWindows", { arch }));
    return { feed: "latest.yml" };
}
