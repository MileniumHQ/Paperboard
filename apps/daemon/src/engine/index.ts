// The daemon's engine: one facade over the workloads (engineWorkloads.ts),
// the runtime packages (enginePackages.ts) and the installed panels
// (enginePanels.ts), plus the panel files, configs and secrets it serves
import { endpointUrl, listEndpoints, PAPERBOARD_ENDPOINTS, PAPERBOARD_ENDPOINTS_OWNER, resolveEndpoint, type EndpointOwner } from "@mileniumhq/paperapi/endpointManifest";
import { readEndpointOverrides, setEndpointOverride } from "../core/endpoints";
import path from "path";
import fs from "fs";
import { hashFile, moveFileSafe, writeFileAtomic, LimitError } from "../core/storage";
import { resolveSecureTargetPath, openResolvedFile, isMissingPathError } from "../core/pathContainment";
import { ProgressCallback, streamToFileWithProgress } from "../packages/download";
import { getPaperboardDir } from "../core/paths";
import { extractArchive } from "./archives";
import { panelServices, PanelServicesManager, type BackupHook, type PageConnection } from "../panels/panelServices";
import { CredentialStore } from "../security/credentials";
import { logger } from "../core/logger";
import { keepLanguage } from "../core/language";
import { currentLanguage, setLanguage, type Language } from "@mileniumhq/paperapi/strings";
import { relabelBlocks } from "@mileniumhq/paperapi/blocks";
import { resolveRegistryUrl } from "../core/util";
import { daemonReleaseKey } from "@mileniumhq/release";
import type { MonitorLifecycle } from "@mileniumhq/paperapi/monitorProtocol";
import { requirePanelId } from "@mileniumhq/paperapi/panelIdentity";
import { WorkloadRegistry, type ProcessStreams, type TerminalStreams } from "./workloads";
import { PackageManager, sanitizeIdOrThrow, type PackageInstallOutcome, type PackageUpdateWait, type ReleaseSource } from "./packages";
import { PanelInstaller, type ExpectedPanelRelease, type UninstallResult } from "./panels";
import type { PanelManifest } from "@mileniumhq/paperapi/protocol";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import type { InstalledPackageRecord, ListedFileEntry } from "@mileniumhq/paperapi";
import { isWriteFileAtomicTemp } from "@mileniumhq/paperapi/fs";
import { Refusal } from "../rpc/errors";
import { ErrorCode } from "../core/protocol";
import { isUploadPart } from "../server/atomicUpload";
import { t } from "../lang";

export type { ProcessStreams, TerminalStreams } from "./workloads";
export type { StagedPackage, PackageUpdateWait, PackageInstallOutcome } from "./packages";
export type { ExpectedPanelRelease, UninstallResult } from "./panels";

// the algorithms a file:download checksum may name
export const DOWNLOAD_CHECKSUM_ALGORITHMS = ["sha1", "sha256", "sha512"];

// bounded payloads: file reads refuse past 16 MiB (larger blobs stream via
// file:download), config payloads past 1 MiB serialized
export const FILE_READ_MAX_BYTES = 16 * 1024 * 1024;
export const CONFIG_MAX_BYTES = 1 * 1024 * 1024;

export class PaperCraneEngine {
    private appDataDir: string;
    private packagesDir: string;
    private filesDir: string;
    private panelsDir: string;
    private configsDir: string;
    private localDir: string;
    private credentialsStore: CredentialStore;
    private services: PanelServicesManager;
    private workloads: WorkloadRegistry;
    private packages: PackageManager;
    private panels: PanelInstaller;
    private registry: ReleaseSource;

    // the release key is fixed in production and the registry is Settings'
    // (resolveRegistryUrl); tests point them at a loopback registry signed
    // with a fixture key, in process or through the same environment the
    // daemon's own updates honor
    constructor(
        baseDir?: string,
        services?: PanelServicesManager,
        registryUrl?: string,
        releaseKey = daemonReleaseKey(),
        options?: { exitWithParentPid?: number },
    ) {
        this.services = services ?? (baseDir ? new PanelServicesManager(baseDir) : panelServices);
        this.appDataDir = baseDir || getPaperboardDir();
        this.packagesDir = path.join(this.appDataDir, "packages");
        this.filesDir = path.join(this.appDataDir, "files");
        this.panelsDir = path.join(this.appDataDir, "panels");
        this.configsDir = path.join(this.appDataDir, "configs");
        this.localDir = path.join(this.appDataDir, "local");

        for (const dir of [
            this.appDataDir,
            this.packagesDir,
            this.filesDir,
            this.panelsDir,
            this.configsDir,
            this.localDir,
        ]) {
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        }
        // local/ holds this computer's credentials (vault, paired tokens, TLS
        // identity): owner-only, so other accounts cannot even list it. The
        // files inside are 0600 regardless; on filesystems without modes
        // (FAT on a USB stick) the chmod is refused and those modes remain.
        if (process.platform !== "win32") {
            try { fs.chmodSync(this.localDir, 0o700); }
            catch (err) { logger.warn(`[engine] could not restrict ${this.localDir} to its owner:`, err); }
        }

        this.credentialsStore = new CredentialStore(this.appDataDir);
        // every package and panel operation holds one of these locks
        const operations = new Set<string>();
        const localDir = this.localDir;
        // asked at each use, so a registry changed in Settings counts from the next install
        this.registry = registryUrl === undefined ? { get url() { return resolveRegistryUrl({ localDir }); }, key: releaseKey } : { url: registryUrl, key: releaseKey };
        this.packages = new PackageManager(this.packagesDir, this.panelsDir, operations, this.registry);
        this.workloads = new WorkloadRegistry(this.localDir, this.packages, options?.exitWithParentPid);
        this.packages.useWorkloads(this.workloads);
        this.panels = new PanelInstaller(
            { panelsDir: this.panelsDir, filesDir: this.filesDir, configsDir: this.configsDir },
            operations, this.services, this.workloads, this.packages, this.credentialsStore, this.registry,
        );
    }

    // Removes interrupted download/install artifacts (*.tmp-*, *.staging-*,
    // and writeFileAtomic's *.<12 hex>.tmp)
    // and recovers swaps a crash interrupted (parkedSwap.ts), in packages
    // and panel releases, and clears interrupted saves in local/ and sync/.
    //
    // Explicit, NOT in the constructor: sweeping deletes live temp files,
    // so it must only run after this instance owns its port. A second
    // daemon constructed during a port race (see index.ts tryStart) must
    // never sweep the first daemon's in-flight downloads.
    public sweepStartupOrphans(): void {
        for (const dir of [this.packagesDir, this.panelsDir]) {
            try {
                for (const entry of fs.readdirSync(dir)) {
                    if (/\.(tmp|staging)-\d+/.test(entry) || isWriteFileAtomicTemp(entry)) {
                        fs.rmSync(path.join(dir, entry), {
                            recursive: true,
                            force: true,
                        });
                    }
                }
            } catch (err) {
                if (errorCode(err) !== "ENOENT") {
                    logger.warn(`[engine] interrupted downloads in ${dir} could not be cleared and stay on disk:`, err);
                }
            }
        }
        // state a killed daemon was saving; this one's own saves are under way already
        const startedAt = Date.now() - process.uptime() * 1000;
        for (const dir of [this.localDir, path.join(this.appDataDir, "sync")]) {
            try {
                for (const entry of fs.readdirSync(dir)) {
                    const file = path.join(dir, entry);
                    if (isWriteFileAtomicTemp(entry) && (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? startedAt) < startedAt) fs.rmSync(file, { force: true });
                }
            } catch (err) {
                if (errorCode(err) !== "ENOENT") logger.warn(`[engine] interrupted saves in ${dir} could not be cleared and stay on disk:`, err);
            }
        }
        this.panels.recoverAtStartup();
        this.packages.recoverAtStartup();
    }

    // Resolves a subpath in one of the managed directories
    public resolvePath(
        type: "panels" | "files" | "packages" | "configs",
        ...parts: string[]
    ): string {
        const base =
            type === "panels"
                ? this.panelsDir
                : type === "files"
                  ? this.filesDir
                  : type === "packages"
                    ? this.packagesDir
                    : this.configsDir;
        return path.join(base, ...parts);
    }

    // Resolves isolated files directory for a panel
    public resolveAppFilesDir(appId?: string): string {
        const dir = this.resolveSecureTargetPath("", appId);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        return dir;
    }

    // Resolves path inside panel isolated storage preventing path traversal
    public resolveSecureTargetPath(targetPath: string, appId?: string): string {
        return resolveSecureTargetPath(this.filesDir, targetPath, appId);
    }

    public getAppDataDir(): string {
        return this.appDataDir;
    }

    // Config filenames are built from validated ids only. There is no
    // fallback to raw input: a traversal id must throw here, never shape
    // a path (the RPC boundary refuses it first with INVALID_PARAMS;
    // this throw is the defense for direct engine callers).
    private configFileName(id: string): string {
        return `${sanitizeIdOrThrow(id, "config")}.json`;
    }

    // globals in local/, panel configs in configs/<id>.json, and an
    // explicit path is workspace data in files/<id>/<path>
    private isAppGlobalConfig(id: string): boolean {
        return id === "app-settings" || id.startsWith("shell-");
    }

    private configFileFor(id: string, configPath?: string): string {
        if (configPath) {
            // panel workspace JSON: the path is panel-relative and the
            // resolver refuses anything that climbs out of the panel dir
            return resolveSecureTargetPath(this.filesDir, configPath, id);
        }
        if (this.isAppGlobalConfig(id)) {
            return path.join(this.localDir, this.configFileName(id));
        }
        return path.join(this.configsDir, this.configFileName(id));
    }

    // Panel file management
    public getFilePath(targetPath: string, appId?: string): string {
        const resolved = this.resolveSecureTargetPath(targetPath, appId);
        // a panel's home belongs to the panel from the start: handing out a
        // path to a home that does not exist made a fresh panel's first
        // spawn/listing fail with "spawn cwd does not exist"
        this.resolveAppFilesDir(appId);
        return resolved;
    }

    // Deletes a file inside isolated storage; a folder and all it holds only
    // when asked to, and the storage itself never (that is file:clear)
    public async deleteFile(
        targetPath: string,
        appId?: string,
        folders = false,
    ): Promise<boolean> {
        const fullPath = this.resolveSecureTargetPath(targetPath, appId);
        let stat: fs.Stats;
        try {
            stat = fs.lstatSync(fullPath);
        } catch (err) {
            if (isMissingPathError(err)) return false;
            throw err;
        }
        if (stat.isFile()) await fs.promises.unlink(fullPath);
        else if (stat.isDirectory() && folders && fullPath !== this.resolveSecureTargetPath("", appId)) await fs.promises.rm(fullPath, { recursive: true });
        else return false;
        return true;
    }

    /** What a folder of isolated storage holds, without links and files still being written. */
    public async listFiles(targetPath: string, appId?: string): Promise<ListedFileEntry[]> {
        this.resolveAppFilesDir(appId);
        const dir = this.resolveSecureTargetPath(targetPath, appId);
        const names = (await fs.promises.readdir(dir)).filter((name) => !isUploadPart(name) && !isWriteFileAtomicTemp(name));
        const listed = await Promise.all(names.map(async (name): Promise<ListedFileEntry | null> => {
            const stat = await fs.promises.lstat(path.join(dir, name)).catch((err: unknown) => {
                // quiet: one that went meanwhile isn't listed; any other failure is the listing's
                if (isMissingPathError(err)) return null;
                throw err;
            });
            if (!stat || (!stat.isFile() && !stat.isDirectory())) return null;
            return { name, kind: stat.isDirectory() ? "folder" : "file", size: stat.isDirectory() ? 0 : stat.size, modified: stat.mtimeMs };
        }));
        return listed.filter((entry) => entry !== null);
    }

    public createFolder(targetPath: string, appId?: string): string {
        const fullPath = this.resolveSecureTargetPath(targetPath, appId);
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        try {
            fs.mkdirSync(fullPath);
        } catch (err) {
            if (errorCode(err) === "EEXIST") throw new Refusal(t("files.thereAlready", { name: path.basename(fullPath) }));
            throw err;
        }
        return fullPath;
    }

    /** Moves or renames inside isolated storage; never over something, and never the storage itself. */
    public moveFile(targetPath: string, to: string, appId?: string): string {
        const from = this.resolveSecureTargetPath(targetPath, appId);
        const dest = this.resolveSecureTargetPath(to, appId);
        const home = this.resolveSecureTargetPath("", appId);
        if (from === home || dest === home) throw new Refusal(t("files.ownFolder"));
        const moved = fs.lstatSync(from, { bigint: true, throwIfNoEntry: false });
        if (!moved) throw new Refusal(t("files.gone", { name: path.basename(from) }));
        if (dest.startsWith(from + path.sep)) throw new Refusal(t("files.intoItself"));
        const there = fs.lstatSync(dest, { bigint: true, throwIfNoEntry: false });
        // a name that differs in case only may be the same entry, and then it's a rename
        const same = there && moved.ino === there.ino && moved.dev === there.dev && dest.toLowerCase() === from.toLowerCase();
        if (there && !same) throw new Refusal(t("files.thereAlready", { name: path.basename(dest) }));
        fs.renameSync(from, dest);
        return dest;
    }

    public async fileExists(
        targetPath: string,
        appId?: string,
    ): Promise<boolean> {
        const fullPath = this.resolveSecureTargetPath(targetPath, appId);
        return fs.existsSync(fullPath);
    }

    public async writeFile(
        targetPath: string,
        content: string,
        appId?: string,
    ): Promise<string> {
        const fullPath = this.resolveSecureTargetPath(targetPath, appId);
        const dir = path.dirname(fullPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const fd = openResolvedFile(fullPath, () => this.resolveSecureTargetPath(targetPath, appId), fs.constants.O_WRONLY | fs.constants.O_CREAT);
        try { fs.ftruncateSync(fd, 0); fs.writeFileSync(fd, content, "utf-8"); }
        finally { fs.closeSync(fd); }
        return fullPath;
    }

    public async readFile(
        targetPath: string,
        appId?: string,
    ): Promise<string | null> {
        const fullPath = this.resolveSecureTargetPath(targetPath, appId);
        if (!fs.existsSync(fullPath)) return null;
        // bounded read: stat first so a runaway data file refuses instead
        // of slurping gigabytes into one WS frame (self-DoS otherwise)
        const fd = openResolvedFile(fullPath, () => this.resolveSecureTargetPath(targetPath, appId));
        try {
            const stat = fs.fstatSync(fd);
            if (stat.size > FILE_READ_MAX_BYTES) {
                throw new LimitError(`File exceeds ${FILE_READ_MAX_BYTES} byte read cap: ${targetPath}`);
            }
            return fs.readFileSync(fd, "utf-8");
        } finally { fs.closeSync(fd); }
    }

    public async clearFiles(appId?: string): Promise<boolean> {
        const base = this.resolveAppFilesDir(appId);
        if (fs.existsSync(base)) {
            await fs.promises.rm(base, { recursive: true, force: true });
        }
        return true;
    }

    public async downloadFile(
        url: string,
        targetPath: string,
        appId: string | undefined,
        options: {
            sha1?: string;
            sha256?: string;
            checksum?: { algorithm: string; value: string };
        } = {},
        onProgress?: ProgressCallback,
        signal?: AbortSignal,
    ): Promise<string> {
        // a checksum the daemon cannot check is refused before any network:
        // ignoring it would install bytes nobody verified
        const checksum = options.checksum;
        const algorithm = checksum ? String(checksum.algorithm).toLowerCase() : undefined;
        if (checksum) {
            if (!algorithm || !DOWNLOAD_CHECKSUM_ALGORITHMS.includes(algorithm)) {
                throw new Error(
                    `Download refused: checksum algorithm ${JSON.stringify(checksum.algorithm)} is not supported (use ${DOWNLOAD_CHECKSUM_ALGORITHMS.join(", ")})`,
                );
            }
            if (typeof checksum.value !== "string" || !checksum.value) {
                throw new Error(`Download refused: the ${algorithm} checksum has no value`);
            }
        }
        const finalDest = this.resolveSecureTargetPath(targetPath, appId);
        const tempPath = `${finalDest}.tmp-${Date.now()}`;
        const dir = path.dirname(finalDest);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

        try {
            await streamToFileWithProgress(
                url,
                tempPath,
                onProgress,
                options.sha1 || (algorithm === "sha1" ? checksum!.value : undefined),
                options.sha256 || (algorithm === "sha256" ? checksum!.value : undefined),
                { signal },
            );
            if (algorithm === "sha512" && (await hashFile(tempPath, "sha512")) !== checksum!.value.toLowerCase()) {
                throw new Error("SHA512 mismatch");
            }

            // the download took a while: containment is proven again right before the move
            await moveFileSafe(tempPath, this.resolveSecureTargetPath(targetPath, appId));
            onProgress?.({ stage: "completed", percent: 100 });
            return finalDest;
        } catch (err) {
            if (fs.existsSync(tempPath))
                await fs.promises.unlink(tempPath).catch((err) => logger.warn(`[engine] ${tempPath} was left on disk:`, err));
            onProgress?.({ stage: "error", percent: 0, message: errorMessage(err) });
            throw err;
        }
    }

    public async getConfig(id: string, configPath?: string): Promise<unknown> {
        // service-owned boundary: traversal ids throw before touching disk
        sanitizeIdOrThrow(id, "config");
        const file = this.configFileFor(id, configPath);
        if (!fs.existsSync(file)) return null;
        try {
            return JSON.parse(await fs.promises.readFile(file, "utf-8"));
        } catch (err) {
            logger.error(`[Paperboard Server] config read failed for ${id}:`, err);
            throw err;
        }
    }

    public async setConfig(id: string, data: unknown, configPath?: string): Promise<boolean> {
        // service-owned boundary: traversal ids throw before touching disk
        sanitizeIdOrThrow(id, "config");
        // null is no document: the file goes, and a read answers null as for one never saved
        if (data === null) {
            await fs.promises.rm(this.configFileFor(id, configPath), { force: true });
            return true;
        }
        // bounded payload: config is small structured state, never a blob
        // store — 1 MiB serialized refuses before the atomic write
        const serialized = JSON.stringify(data, null, 2);
        if (Buffer.byteLength(serialized, "utf8") > CONFIG_MAX_BYTES) {
            throw new LimitError(
                `Config "${id}" exceeds ${CONFIG_MAX_BYTES} byte payload cap`,
            );
        }
        const file = this.configFileFor(id, configPath);
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await writeFileAtomic(file, serialized);
        return true;
    }

    /** Shows the language the app that drives this computer shows, from now on and after a restart: its own blocks are named in it, and it tells the panels' services and the apps listing its panels. */
    public async useLanguage(language: Language): Promise<void> {
        if (language === currentLanguage()) return;
        await keepLanguage(this.localDir, language);
        setLanguage(language);
        // Paperboard's own blocks are named in it too
        await relabelBlocks();
        this.services.tellLanguage(language);
        // panels are listed in the language too
        this.panels.changed();
    }

    // Secret vault delegation — daemon-owned store, see credentials.ts
    public setSecret(name: string, value: string, panelId: string): void {
        this.credentialsStore.set(name, value, panelId);
    }

    public getSecret(name: unknown, panelId: string): { found: boolean; value: string | null } {
        return this.credentialsStore.get(name, panelId);
    }

    public deleteSecret(name: unknown, panelId: string): boolean {
        return this.credentialsStore.delete(name, panelId);
    }

    public listSecrets(panelId: string): string[] {
        return this.credentialsStore.list(panelId);
    }

    public purgeSecrets(panelId: string): number {
        return this.credentialsStore.purge(panelId);
    }

    public async extractArchive(archivePath: string, destDir: string): Promise<void> {
        return extractArchive(archivePath, destDir);
    }

    // ─── workloads (engineWorkloads.ts) ─────────────────────────────────

    public createTerminal(
        id: string,
        options: { cols?: number; rows?: number; cwd?: string; env?: Record<string, string>; shell?: string; owner?: string | null },
        streams: TerminalStreams,
        subscriber?: object,
    ): Promise<void> {
        return this.workloads.createTerminal(id, options, streams, subscriber);
    }
    public writeTerminal(id: string, data: string): void { this.workloads.writeTerminal(id, data); }
    public terminalState(id: string): { foreground: string; cwd: string } { return this.workloads.terminalState(id); }
    public resizeTerminal(id: string, cols: number, rows: number): void { this.workloads.resizeTerminal(id, cols, rows); }
    public destroyTerminal(id: string): Promise<void> { return this.workloads.destroyTerminal(id); }
    public attachTerminal(id: string, subscriber: object, streams: TerminalStreams): Promise<boolean> {
        return this.workloads.attachTerminal(id, subscriber, streams);
    }
    public isTerminalRunning(id: string): Promise<boolean> { return this.workloads.isTerminalRunning(id); }
    public startProcess(...args: Parameters<WorkloadRegistry["startProcess"]>): Promise<void> { return this.workloads.startProcess(...args); }
    public writeProcess(id: string, data: string): void { this.workloads.writeProcess(id, data); }
    public closeProcessInput(id: string): void { this.workloads.closeProcessInput(id); }
    public killProcess(id: string, signal = "SIGTERM"): Promise<void> { return this.workloads.killProcess(id, signal); }
    public isProcessRunning(id: string): Promise<boolean> { return this.workloads.isProcessRunning(id); }
    public attachProcess(id: string, subscriber: object, streams?: ProcessStreams): Promise<boolean> { return this.workloads.attachProcess(id, subscriber, streams); }
    public detachStreams(subscriber: object): void { this.workloads.detachStreams(subscriber); }
    public setClientOwner(id: string, owner: string | null): void { this.workloads.setClientOwner(id, owner); }
    public holdsUpdates(id: string): boolean { return this.workloads.holdsUpdates(id); }
    public panelWorkloads(panelId: string): string[] { return this.workloads.panelWorkloads(panelId); }
    /** Each live workload's supervisor process and the panel that created it (null: the host). */
    public workloadRoots(): Array<{ owner: string | null; pid: number }> { return this.workloads.workloadRoots(); }
    public recoverRunningSupervisors(): Promise<void> { return this.workloads.recoverRunningSupervisors(); }
    public disposeClients(graceMs?: number): Promise<number> { return this.workloads.disposeClients(graceMs); }
    public releaseAllClients(): void { this.workloads.releaseAllClients(); }
    public killAllClients(): void { this.workloads.killAllClients(); }

    /** Hears every panel service and workload start and exit from now on
     * (the traffic monitor); returns the unsubscribe. */
    public onLifecycle(listener: (change: MonitorLifecycle) => void): () => void {
        const offWorkloads = this.workloads.onLifecycle(listener);
        const offServices = this.services.onLifecycle(listener);
        return () => {
            offWorkloads();
            offServices();
        };
    }

    // ─── runtime packages (enginePackages.ts) ───────────────────────────

    public isPackageInstalled(packageName: string, version?: string): boolean { return this.packages.isPackageInstalled(packageName, version); }
    public getPackageIndex(): Record<string, InstalledPackageRecord> { return this.packages.getPackageIndex(); }
    public getPackagePath(packageName: string): string { return this.packages.getPackagePath(packageName); }
    public recordPackageUse(packageName: string, panelId: string): void { this.packages.recordPackageUse(packageName, panelId); }
    public releasePackages(panelId: string, packageName: string): Promise<string[]> { return this.packages.releasePackages(panelId, packageName); }
    public pendingPackageUpdates(): PackageUpdateWait[] { return this.packages.pendingPackageUpdates(); }
    public applyReadyStagedPackages(): Promise<void> { return this.packages.applyReadyStagedPackages(); }
    public downloadPackage(packageName: string, onProgress?: ProgressCallback, expectedSha256?: string, options: { allowDowngrade?: boolean } = {}): Promise<PackageInstallOutcome> {
        return this.packages.downloadPackage(packageName, onProgress, expectedSha256, options);
    }

    // ─── panels (enginePanels.ts) and their services ────────────────────

    /**
     * The URL an endpoint uses now: one of Paperboard's, or of an installed
     * panel's. The registry is the one this daemon installs from, so a page
     * that asks shows the releases the daemon will install.
     */
    public async endpoint(owner: string, id: string): Promise<string> {
        if (owner === PAPERBOARD_ENDPOINTS_OWNER) {
            if (id === "registry") return this.registry.url;
            return resolveEndpoint(PAPERBOARD_ENDPOINTS, readEndpointOverrides(this.localDir), owner, id);
        }
        const manifest = await this.panels.manifestOf(owner);
        return resolveEndpoint(manifest.endpoints ?? {}, readEndpointOverrides(this.localDir), manifest.id, id);
    }

    /** Paperboard's endpoints, then each installed panel's that declares some, as Settings lists them. */
    public async listEndpoints(): Promise<EndpointOwner[]> {
        const overrides = readEndpointOverrides(this.localDir);
        const { panels } = await this.panels.listPanels();
        return [
            { owner: PAPERBOARD_ENDPOINTS_OWNER, endpoints: listEndpoints(PAPERBOARD_ENDPOINTS, overrides, PAPERBOARD_ENDPOINTS_OWNER) },
            ...panels
                .filter((panel) => panel.endpoints && Object.keys(panel.endpoints).length > 0)
                .map((panel) => ({ owner: panel.id, endpoints: listEndpoints(panel.endpoints!, overrides, panel.id) })),
        ];
    }

    /** Changes one endpoint's URL, or puts it back with null; answers the URL it uses now. */
    public async setEndpoint(owner: string, id: string, url: string | null): Promise<string> {
        const declared = owner === PAPERBOARD_ENDPOINTS_OWNER ? PAPERBOARD_ENDPOINTS : ((await this.panels.manifestOf(owner)).endpoints ?? {});
        return setEndpointOverride(owner, declared, id, url === null ? null : endpointUrl(url), this.localDir);
    }

    /** the registry this daemon installs from, and the key its releases are signed with */
    public releaseSource(): ReleaseSource { return this.registry; }
    public listPanels(): Promise<{ panels: PanelManifest[]; invalid: Array<{ id: string; error: string }> }> { return this.panels.listPanels(); }
    public installPanel(panelId: string, expected: ExpectedPanelRelease = {}, onProgress?: ProgressCallback): Promise<PanelManifest> {
        return this.panels.installPanel(panelId, expected, onProgress);
    }
    public updateInUse(...args: Parameters<PanelInstaller["updateInUse"]>): ReturnType<PanelInstaller["updateInUse"]> { return this.panels.updateInUse(...args); }
    /**
     * An update nobody stood by for (the updater, or this computer catching
     * up with the others): a panel running something people rely on
     * (important or long running) is held, and the answer names those
     * processes; anything else it runs stops for the install and is started
     * again by the panel. Never brings back a panel removed meanwhile.
     */
    public async updatePanel(panelId: string, expected: ExpectedPanelRelease, onProgress?: ProgressCallback): Promise<{ panel: PanelManifest } | { held: { processes: string[] } }> {
        // another computer's app already updated it
        const current = (await this.listPanels()).panels.find((panel) => panel.id === panelId);
        if (current && expected.version !== undefined && current.version === expected.version) return { panel: current };
        const processes = this.panelWorkloads(panelId);
        const holding = processes.filter((processId) => this.holdsUpdates(processId));
        if (holding.length > 0) return { held: { processes: holding } };
        if (processes.length > 0) {
            const { installed, failures } = await this.updateInUse({ panels: [{ id: panelId, expected }] }, (_target, payload) => onProgress?.(payload));
            const failure = failures[`panel:${panelId}`];
            if (failure) throw new Error(failure);
            return { panel: installed[0]! };
        }
        if (this.panelPlace(panelId) === null) throw new Refusal(t("panels.removedHere", { panel: panelId }), ErrorCode.NOT_FOUND);
        return { panel: await this.installPanel(panelId, expected, onProgress) };
    }
    public restartPanelService(panelId: string): Promise<boolean> { return this.panels.restartPanelService(panelId); }
    public uninstallPanel(panelId: string, options?: { deleteData?: boolean }): Promise<UninstallResult> { return this.panels.uninstallPanel(panelId, options); }
    public panelPlace(panelId: string): "installed" | "linked" | null { return this.panels.panelPlace(panelId); }
    public installedPanels(): readonly { id: string; version: string }[] { return this.panels.installedPanels(); }
    public isPanelDisabled(panelId: string): boolean { return this.panels.isPanelDisabled(panelId); }
    public setPanelEnabled(panelId: string, enabled: boolean, stop: boolean): Promise<{ held?: string[] }> { return this.panels.setPanelEnabled(panelId, enabled, stop); }
    public panelsChanged(): void { this.panels.changed(); }
    /** Hears that the installed panels, or how their services are, may have changed; returns the unsubscribe. */
    public onPanelsChanged(listener: () => void): () => void {
        const offPanels = this.panels.onChanged(listener);
        const offServices = this.services.onLifecycle((change) => {
            if (change.type === "service" && (change.state === "ready" || change.state === "failed" || change.state === "exited")) listener();
        });
        return () => {
            offPanels();
            offServices();
        };
    }
    public isPanelInstalled(panelId: string): boolean { return this.panels.isPanelInstalled(panelId); }
    public installedPanelVersion(panelId: string): string | null { return this.panels.installedPanelVersion(panelId); }
    public withPanelOperation<T>(panelId: string, fn: () => Promise<T>): Promise<T> { return this.panels.withPanelOperation(panelId, fn); }
    public onPanelDataDeleted(listener: (panelId: string) => void | Promise<void>): () => void { return this.panels.onPanelDataDeleted(listener); }

    /** Panel service children that have not exited. */
    public runningServiceCount(): number { return this.services.runningCount(); }
    public adopted(): Promise<void> { return this.workloads.adopted(); }
    public stopAllServices(graceMs?: number): Promise<{ stopped: number; failed: string[] }> { return this.services.stopAllServices(graceMs); }
    /** Each running panel service's process, by panel. */
    public serviceRoots(): Array<{ panelId: string; pid: number }> { return this.services.processRoots(); }
    /** the backup hooks the panel's running service has; see PanelServicesManager.backupHooks */
    public backupHooks(panelId: string): ReadonlySet<BackupHook> | null {
        return this.services.backupHooks(requirePanelId(panelId));
    }
    /** asks the panel's running service one of its backup hooks; see PanelServicesManager.askBackupHook */
    public askBackupHook(panelId: string, hook: BackupHook, payload: Record<string, unknown>): Promise<unknown> {
        return this.services.askBackupHook(requirePanelId(panelId), hook, payload);
    }
    /** one of the panel's pages is open on `connection` until it closes; see PanelServicesManager.pageOpened */
    public pageOpened(panelId: string, connection: PageConnection): void {
        this.services.pageOpened(panelId, connection);
    }
}
