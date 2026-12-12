// Installed panels under panels/: listing them, verified installs and
// updates from the registry, uninstalling, and swapping a panel's data in
// for a restore, each holding the panel's operation lock
import path from "path";
import fs from "fs";
import type { PanelManifest } from "@mileniumhq/paperapi/protocol";
import { isRecord, moveFileSafe, panelFilesDirName } from "../core/storage";
import { validatePanelManifest } from "../panels/panelManifest";
import { ProgressCallback, streamToFileWithProgress } from "../packages/download";
import { logger } from "../core/logger";
import { extractArchive } from "./archives";
import type { PanelServicesManager } from "../panels/panelServices";
import type { CredentialStore } from "../security/credentials";
import { RpcError } from "../rpc/errors";
import { ErrorCode } from "../core/protocol";
import { requireReleaseOrder } from "../packages/releasePolicy";
import { needsNewerPaperboard } from "../panels/panelNeeds";
import { isPanelId, requirePanelId } from "@mileniumhq/paperapi/panelIdentity";
import { fetchRegistryRecord } from "../packages/registryRecord";
import { releaseMessage, requireReleaseSignature, semverGt } from "@mileniumhq/release";
import { recoverParked, swapParked } from "../packages/parkedSwap";
import type { WorkloadRegistry } from "./workloads";
import { sanitizeIdOrThrow, type PackageManager, type ReleaseSource } from "./packages";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { t } from "../lang";

// what a caller expects to install (the release it showed the user or
// planned an update to); the daemon's own registry lookup must agree
export interface ExpectedPanelRelease {
    allowDowngrade?: boolean;
    version?: string;
    sha256?: string;
    /** the registry's release, as long as it is this one or newer (the version the other computers run) */
    atLeast?: string;
}

/**
 * What an uninstall did. It resolves only once the panel is gone; the panel
 * RPC (panel:uninstall) replies with these fields beside `success`.
 */
export interface UninstallResult {
    /**
     * Set when the panel is uninstalled but packages only it used could not
     * be removed (they stay on disk). The user must be shown it: it names the
     * panel and each package with its reason.
     */
    packagesWarning?: string;
}

// a process stopped for an update gets this long to exit on its terminate
// signal (a game server saving its world) before it is killed
const UPDATE_STOP_GRACE_MS = 30_000;

export interface PanelDirs {
    panelsDir: string;
    filesDir: string;
    configsDir: string;
}

// Formats a clean reason when a panel folder or dev-link symlink cannot be
// stat'd (e.g. a Windows symlink/junction pointing to an unplugged drive).
export function describeUnavailablePanelPath(
    target: string | null,
    driveExists: (root: string) => boolean = fs.existsSync,
): string {
    if (target) {
        const driveMatch = /^(?:\\\\\?\\)?([A-Za-z]):[\\/]/.exec(target);
        if (driveMatch) {
            const letter = driveMatch[1]!.toUpperCase();
            const display = target.replace(/^\\\\\?\\/, "");
            if (!driveExists(`${letter}:\\`)) {
                return t("panels.folderOnDrive", { folder: display, drive: letter });
            }
            return t("panels.linkedFolderMissing", { folder: display });
        }
        return t("panels.linkedFolderMissing", { folder: target });
    }
    return t("panels.folderMissing");
}

export class PanelInstaller {
    private panelsDir: string;
    private filesDir: string;
    private configsDir: string;
    private readonly dataDeletedListeners = new Set<(panelId: string) => void | Promise<void>>();
    private readonly changedListeners = new Set<() => void>();
    /** installedPanels(), and the panels folder's modified time it was read at */
    private installed: { folder: number | null; panels: { id: string; version: string }[] } | null = null;

    constructor(
        dirs: PanelDirs,
        // the install locks every package and panel operation shares
        private operations: Set<string>,
        private services: PanelServicesManager,
        private workloads: WorkloadRegistry,
        private packages: PackageManager,
        private credentialsStore: CredentialStore,
        private registry: ReleaseSource,
    ) {
        this.panelsDir = dirs.panelsDir;
        this.filesDir = dirs.filesDir;
        this.configsDir = dirs.configsDir;
    }

    // Startup only, by the daemon that owns the data dir: a panel release a
    // crash interrupted is put back, or its leftover removed
    public recoverAtStartup(): void {
        recoverParked(this.panelsDir, "replaced");
    }

    // a panel's operation lock: install, restart, uninstall, backup and
    // restore exclude each other
    private async locked<T>(cleanId: string, fn: () => Promise<T>): Promise<T> {
        const key = `panel:${cleanId}`;
        if (this.operations.has(key)) throw new RpcError(ErrorCode.CONFLICT, t("panels.busy", { panel: cleanId }));
        this.operations.add(key);
        try {
            return await fn();
        } finally {
            this.operations.delete(key);
        }
    }

    // a panel's config document, configs/<id>.json
    private configName(cleanId: string): string {
        return `${sanitizeIdOrThrow(cleanId, "config")}.json`;
    }

    // Manifest hunt: root manifest.json, else one level of subdirectories
    private findManifestFile(dir: string): string | null {
        const root = path.join(dir, "manifest.json");
        if (fs.existsSync(root)) return root;
        if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
        for (const sub of fs.readdirSync(dir)) {
            const candidate = path.join(dir, sub, "manifest.json");
            if (fs.existsSync(candidate)) return candidate;
        }
        return null;
    }

    /** One installed panel's validated manifest; throws when it isn't installed or its manifest is broken. */
    public async manifestOf(panelId: string): Promise<PanelManifest> {
        const cleanId = requirePanelId(panelId);
        const manifestPath = this.findManifestFile(path.join(this.panelsDir, cleanId));
        if (!manifestPath) throw new RpcError(ErrorCode.NOT_FOUND, t("panels.notInstalled", { panel: cleanId }));
        return validatePanelManifest(JSON.parse(await fs.promises.readFile(manifestPath, "utf-8")), cleanId) as PanelManifest;
    }

    // Installed panels, and the ones whose manifest can't be read or is
    // invalid: those are named with the reason instead of vanishing, so the
    // shell can say why a panel is missing and still offer to remove it.
    public async listPanels(): Promise<{ panels: PanelManifest[]; invalid: Array<{ id: string; error: string }> }> {
        const panels: PanelManifest[] = [];
        const invalid: Array<{ id: string; error: string }> = [];
        if (!fs.existsSync(this.panelsDir)) return { panels, invalid };
        for (const entry of await fs.promises.readdir(this.panelsDir)) {
            if (entry.startsWith(".")) continue;
            const panelPath = path.join(this.panelsDir, entry);
            try {
                const linkStat = fs.lstatSync(panelPath, { throwIfNoEntry: false });
                if (!linkStat) continue;
                let stat: fs.Stats;
                try {
                    stat = fs.statSync(panelPath);
                } catch (statErr) {
                    const code = errorCode(statErr);
                    if (code === "ENOENT" || code === "ENOTDIR" || code === "EIO") {
                        let target: string | null = null;
                        if (linkStat.isSymbolicLink()) {
                            try {
                                target = fs.readlinkSync(panelPath);
                            } catch {
                                // quiet: unreadable symlink target still gets a clean missing-folder message
                            }
                        }
                        throw new Error(describeUnavailablePanelPath(target));
                    }
                    throw statErr;
                }
                // a stray file beside the panel folders is not a panel
                if (!stat.isDirectory()) continue;
                const manifestPath = this.findManifestFile(panelPath);
                if (!manifestPath) throw new Error("it has no manifest.json");
                const validated = validatePanelManifest(JSON.parse(await fs.promises.readFile(manifestPath, "utf-8")), entry);
                const isDevLink = linkStat.isSymbolicLink();
                const serviceError = this.services.failure(entry);
                panels.push({
                    ...validated,
                    base: validated.base || "./dist/index.html",
                    isInstalled: true,
                    isDevLink,
                    isLinked: isDevLink,
                    ...(isDevLink ? { installSource: "dev" as const } : {}),
                    ...(serviceError ? { serviceError } : {}),
                    ...(this.services.disabled.has(entry) ? { disabled: true } : {}),
                } as PanelManifest);
            } catch (err) {
                const error = errorMessage(err);
                logger.error(`[Paperboard Server] panel ${entry} is not listed: its manifest is unreadable or invalid: ${error}`);
                invalid.push({ id: entry, error });
            }
        }
        return { panels, invalid };
    }

    // Installs the registry's current release of a panel. The daemon asks
    // its own registry which release that is and which bytes are right, and
    // downloads only from the registry: a caller names the panel and may
    // state what it expects, never where the bytes come from.
    public async installPanel(
        panelId: string,
        expected: ExpectedPanelRelease = {},
        onProgress?: ProgressCallback,
    ): Promise<PanelManifest> {
        const cleanId = requirePanelId(panelId);
        const manifest = await this.locked(cleanId, () => this.installPanelRelease(cleanId, expected, onProgress));
        this.changed();
        return manifest;
    }

    /**
     * Stop and update: the workloads the given updates wait for stop once
     * (each owning panel's beforeUpdate first), every staged package swaps
     * in and every panel release installs, and each owner hears the update
     * end once (afterUpdate) so it starts them again. A target that fails
     * does not stop the others: resolves with the panels installed and why
     * each failed target failed, by target ("panel:<id>", "package:<name>").
     */
    public async updateInUse(
        targets: { panels?: Array<{ id: string; expected?: ExpectedPanelRelease }>; packages?: string[] },
        onProgress?: (target: string, payload: Parameters<ProgressCallback>[0]) => void,
    ): Promise<{ installed: PanelManifest[]; failures: Record<string, string> }> {
        const panels = (targets.panels ?? []).map((p) => ({ id: requirePanelId(p.id), expected: p.expected ?? {} }));
        const packages = (targets.packages ?? []).map((name) => sanitizeIdOrThrow(name, "package"));
        if (panels.length === 0 && packages.length === 0) throw new Error("Nothing to update");
        for (const name of packages) {
            if (!this.packages.hasStaged(name)) throw new Error(`No update of ${name} is waiting`);
        }
        const processes = [...new Set([
            ...panels.flatMap((p) => this.workloads.panelWorkloads(p.id)),
            ...packages.flatMap((name) => this.packages.packageUsers(name).map((u) => u.processId)),
        ])];
        const owners = new Map<string, string[]>();
        for (const id of processes) {
            const owner = this.workloads.clientOwner(id);
            if (owner) owners.set(owner, [...(owners.get(owner) ?? []), id]);
        }
        const all = [...panels.map((p) => `panel:${p.id}`), ...packages.map((n) => `package:${n}`)];
        for (const target of all) onProgress?.(target, { stage: "stopping", percent: 0, message: "Stopping processes" });
        await this.stopWorkloadsForUpdate(processes);
        const failures: Record<string, string> = {};
        const installed: PanelManifest[] = [];
        for (const name of packages) {
            const target = `package:${name}`;
            try {
                onProgress?.(target, { stage: "extracting", percent: 50, message: "Installing" });
                await this.packages.applyStagedPackage(name);
                const left = this.packages.packageUpdateWait(name);
                if (left?.error) throw new Error(left.error);
                if (left) throw new Error(t("panels.packageStillInUse", { name, count: left.blockedBy.length }));
                onProgress?.(target, { stage: "completed", percent: 100, message: "Installed successfully" });
            } catch (err) {
                failures[target] = errorMessage(err);
            }
        }
        for (const panel of panels) {
            const target = `panel:${panel.id}`;
            try {
                // an update never brings back a panel that was removed meanwhile
                if (this.panelPlace(panel.id) === null) throw new Error(t("panels.removedMeanwhile"));
                installed.push(await this.installPanel(panel.id, panel.expected, (payload) => onProgress?.(target, payload)));
            } catch (err) {
                failures[target] = errorMessage(err);
            }
        }
        const failed = Object.entries(failures);
        const error = failed.length ? failed.map(([target, why]) => `${target.slice(target.indexOf(":") + 1)}: ${why}`).join("; ") : undefined;
        for (const [owner, ids] of owners) {
            this.services.tellUpdateEnded(owner, { processes: ids, ok: !error, ...(error ? { error } : {}) });
        }
        return { installed, failures };
    }

    // each owning panel's service stops its own first; whatever is still
    // running then gets a terminate signal and time to exit cleanly
    private async stopWorkloadsForUpdate(processes: string[]): Promise<void> {
        const byOwner = new Map<string, string[]>();
        for (const id of processes) {
            const owner = this.workloads.clientOwner(id);
            if (owner) byOwner.set(owner, [...(byOwner.get(owner) ?? []), id]);
        }
        const told: [owner: string, ids: string[]][] = [];
        try {
            for (const [owner, ids] of byOwner) {
                try {
                    await this.services.prepareForUpdate(owner, ids);
                } catch (err) {
                    throw new Error(t("panels.couldNotStop", { panel: owner, reason: errorMessage(err) }), { cause: err });
                }
                told.push([owner, ids]);
            }
            for (const id of processes) {
                await this.workloads.stop(id, "SIGTERM", UPDATE_STOP_GRACE_MS);
            }
        } catch (err) {
            // called off: the ones that stopped theirs for it start them again
            for (const [owner, ids] of told) this.services.tellUpdateEnded(owner, { processes: ids, ok: false, error: errorMessage(err) });
            throw err;
        }
    }

    // the registry record is the authority for the release; any caller
    // expectation that disagrees with it refuses the install
    private async resolvePanelRelease(id: string, expected: ExpectedPanelRelease): Promise<{ version: string; sha256: string }> {
        let raw: unknown;
        try {
            raw = await fetchRegistryRecord(`${this.registry.url}/panel/${encodeURIComponent(id)}.json`);
        } catch (err) {
            throw new Error(`Install refused for "${id}": registry record unavailable (${errorMessage(err)})`);
        }
        if (!isRecord(raw)) throw new Error(`Install refused for "${id}": the registry record is not an object`);
        if (raw.id !== id) throw new Error(`Install refused for "${id}": the registry record names a different panel`);
        if (typeof raw.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(raw.sha256)) {
            throw new Error(`Install refused for "${id}": registry did not provide a sha256 checksum`);
        }
        if (typeof raw.version !== "string" || !raw.version) {
            throw new Error(`Install refused for "${id}": registry did not provide a version`);
        }
        const sha256 = raw.sha256.toLowerCase();
        // the registry's facts count only when the offline release key
        // signed them: a registry compromise cannot list its own bytes
        requireReleaseSignature(releaseMessage.panel(id, raw.version, sha256), raw.signature, `"${id}"`, this.registry.key);
        if (expected.sha256 !== undefined && expected.sha256.toLowerCase() !== sha256) {
            throw new Error(`Install refused for "${id}": the registry now lists different bytes than the release requested`);
        }
        if (expected.version !== undefined && expected.version !== raw.version) {
            throw new Error(`Install refused for "${id}": requested version ${expected.version}, the registry lists ${raw.version}`);
        }
        if (expected.atLeast !== undefined && semverGt(expected.atLeast, raw.version)) {
            throw new Error(`Install refused for "${id}": your other computers run ${expected.atLeast}, and the registry lists only ${raw.version}`);
        }
        // asked before the download: the archive's own manifest is checked again once it's here
        const tooNew = needsNewerPaperboard({ ...(isRecord(raw.manifest) ? raw.manifest : {}), id, name: raw.name, version: raw.version });
        if (tooNew) throw new RpcError(ErrorCode.UNAVAILABLE, tooNew);
        return { version: raw.version, sha256 };
    }

    private async installPanelRelease(cleanId: string, expected: ExpectedPanelRelease, onProgress?: ProgressCallback): Promise<PanelManifest> {
        const release = await this.resolvePanelRelease(cleanId, expected);
        const downloadUrl = `${this.registry.url}/panel/${encodeURIComponent(cleanId)}/download`;
        const targetDir = path.join(this.panelsDir, cleanId);

        if (fs.lstatSync(targetDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
            throw new Error(`Panel "${cleanId}" is currently symlinked for development. Remove the dev link before installing from registry.`);
        }
        if (fs.existsSync(targetDir)) {
            const version = this.installedPanelVersion(cleanId);
            if (!version) throw new Error(`Install refused for "${cleanId}": installed manifest has no version`);
            requireReleaseOrder(release, [{ version }], expected);
        }
        const stagingDir = `${targetDir}.staging-${Date.now()}`;
        const tempArchive = path.join(
            this.panelsDir,
            `${cleanId}.tmp-${Date.now()}.tar.gz`,
        );

        try {
            onProgress?.({ stage: "downloading", percent: 0, message: "Downloading" });
            await streamToFileWithProgress(
                downloadUrl,
                tempArchive,
                onProgress,
                undefined,
                release.sha256,
            );
            onProgress?.({ stage: "extracting", percent: 100, message: "Installing" });

            if (fs.existsSync(stagingDir)) {
                await fs.promises.rm(stagingDir, {
                    recursive: true,
                    force: true,
                });
            }
            fs.mkdirSync(stagingDir, { recursive: true });
            await extractArchive(tempArchive, stagingDir);

            // collapse a single top-level wrapper folder to the root
            let contentDir = stagingDir;
            const stagingEntries = fs.readdirSync(stagingDir);
            if (
                stagingEntries.length === 1 &&
                fs.statSync(path.join(stagingDir, stagingEntries[0])).isDirectory()
            ) {
                contentDir = path.join(stagingDir, stagingEntries[0]);
            }

            // the archive must say what it is, and agree with the request
            // and the registry record, before anything activates
            const manifestFile = this.findManifestFile(contentDir);
            if (!manifestFile) {
                throw new Error(`Install refused for "${cleanId}": the archive has no manifest.json`);
            }
            const rawManifest = JSON.parse(await fs.promises.readFile(manifestFile, "utf-8"));
            if (rawManifest?.id !== cleanId) {
                throw new Error(`Install refused for "${cleanId}": the archive's manifest names ${JSON.stringify(rawManifest?.id)}`);
            }
            if (rawManifest.version !== release.version) {
                throw new Error(`Install refused for "${cleanId}": the archive is version ${JSON.stringify(rawManifest.version)}, the registry lists ${release.version}`);
            }
            const manifest = validatePanelManifest(rawManifest, cleanId);
            const tooNew = needsNewerPaperboard(manifest);
            if (tooNew) throw new RpcError(ErrorCode.UNAVAILABLE, tooNew);

            await this.services.stopService(cleanId);
            await this.workloads.stopPanelWorkloads(cleanId);

            // the live release is parked only until the new one is ready. A
            // failed activation removes the new release and starts the
            // previous one again in place; a successful one leaves no copy.
            const hadPrevious = fs.existsSync(targetDir);
            await swapParked([targetDir], "replaced", async () => {
                await moveFileSafe(contentDir, targetDir);
                await this.services.startAndWait(cleanId);
            }, {
                before: () => this.services.stopService(cleanId),
                after: async () => { if (hadPrevious) await this.services.startAndWait(cleanId); },
            });
            await fs.promises
                .rm(stagingDir, { recursive: true, force: true })
                .catch((err) => logger.warn(`[engine] the staging copy ${stagingDir} was left on disk:`, err));

            return {
                ...(manifest as PanelManifest),
                id: manifest.id || cleanId,
                publisher: manifest.publisher,
                isInstalled: true,
            };
        } catch (err) {
            await fs.promises
                .rm(stagingDir, { recursive: true, force: true })
                .catch((cleanupErr) => logger.warn(`[engine] the staging copy ${stagingDir} was left on disk:`, cleanupErr));
            throw err;
        } finally {
            if (fs.existsSync(tempArchive))
                await fs.promises.unlink(tempArchive).catch((err) => logger.warn(`[engine] the download ${tempArchive} was left on disk:`, err));
        }
    }

    /** Restarts only the panel's service child. Workloads it started through
     * process:run/terminals are daemon-owned clients and keep running.
     * Resolves true once the new generation reports ready, false when the
     * panel declares no service. */
    public async restartPanelService(panelId: string): Promise<boolean> {
        const cleanId = requirePanelId(panelId);
        return this.locked(cleanId, async () => {
            if (!fs.existsSync(path.join(this.panelsDir, cleanId))) throw new RpcError(ErrorCode.NOT_FOUND, t("panels.notInstalled", { panel: cleanId }));
            await this.services.stopService(cleanId);
            return this.services.startAndWait(cleanId);
        });
    }

    // ─── Which panels this computer has and runs ─────────────────────────

    /** How the panel is here: installed, or linked from a working tree; null when it isn't. */
    public panelPlace(panelId: string): "installed" | "linked" | null {
        const stat = fs.lstatSync(path.join(this.panelsDir, requirePanelId(panelId)), { throwIfNoEntry: false });
        if (!stat) return null;
        return stat.isSymbolicLink() ? "linked" : "installed";
    }

    /**
     * The panels installed here from the registry, and their versions. The
     * keeper asks on every shared-list and service event, and a scan reads
     * every manifest, so the scan is kept until an install or removal here
     * (`changed`) or until the panels folder itself changes (a folder put
     * there or taken away by hand).
     */
    public installedPanels(): readonly { id: string; version: string }[] {
        const folder = fs.statSync(this.panelsDir, { throwIfNoEntry: false })?.mtimeMs ?? null;
        if (this.installed?.folder !== folder) this.installed = null;
        this.installed ??= { folder, panels: this.readInstalledPanels() };
        return this.installed.panels;
    }

    private readInstalledPanels(): { id: string; version: string }[] {
        if (!fs.existsSync(this.panelsDir)) return [];
        return fs.readdirSync(this.panelsDir).flatMap((id) => {
            if (!isPanelId(id) || this.panelPlace(id) !== "installed") return [];
            const manifest = this.findManifestFile(path.join(this.panelsDir, id));
            if (!manifest) return [];
            try {
                const read = JSON.parse(fs.readFileSync(manifest, "utf-8"));
                // an unfinished install's folder isn't called what its panel is
                return read?.id === id && typeof read.version === "string" && read.version ? [{ id, version: read.version as string }] : [];
            } catch (err) {
                logger.warn(`[engine] ${id} isn't given to other computers: its manifest is unreadable:`, err); // quiet: the panel list says so
                return [];
            }
        });
    }

    public isPanelDisabled(panelId: string): boolean {
        return this.services.disabled.has(requirePanelId(panelId));
    }

    /**
     * Runs the panel on this computer, or doesn't: its service and what it
     * runs stop, and its code and data stay. Disabling one that runs
     * something is held unless `stop`, and answers with it.
     */
    public async setPanelEnabled(panelId: string, enabled: boolean, stop: boolean): Promise<{ held?: string[] }> {
        const cleanId = requirePanelId(panelId);
        return this.locked(cleanId, async (): Promise<{ held?: string[] }> => {
            if (this.panelPlace(cleanId) === null) throw new RpcError(ErrorCode.NOT_FOUND, t("panels.notInstalled", { panel: cleanId }));
            if (enabled) {
                this.services.disabled.set(cleanId, false);
                await this.services.startAndWait(cleanId);
                return {};
            }
            const processes = this.workloads.panelWorkloads(cleanId);
            if (processes.length > 0 && !stop) return { held: processes };
            await this.stopWorkloadsForUpdate(processes);
            this.services.disabled.set(cleanId, true);
            await this.services.stopService(cleanId);
            // what its service started while it was told to stop
            await this.workloads.stopPanelWorkloads(cleanId);
            return {};
        }).finally(() => this.changed());
    }

    /** Hears that the panels here, or how they are, may have changed; returns the unsubscribe. */
    public onChanged(listener: () => void): () => void {
        this.changedListeners.add(listener);
        return () => this.changedListeners.delete(listener);
    }

    public changed(): void {
        this.installed = null;
        for (const listener of [...this.changedListeners]) listener();
    }

    // ─── Panel data, for backups ─────────────────────────────────────────

    public isPanelInstalled(panelId: string): boolean {
        return this.findManifestFile(path.join(this.panelsDir, requirePanelId(panelId))) !== null;
    }

    /** the installed panel's manifest version, null when it declares none */
    public installedPanelVersion(panelId: string): string | null {
        const cleanId = requirePanelId(panelId);
        const manifestFile = this.findManifestFile(path.join(this.panelsDir, cleanId));
        if (!manifestFile) throw new RpcError(ErrorCode.NOT_FOUND, t("panels.notInstalled", { panel: cleanId }));
        const version = JSON.parse(fs.readFileSync(manifestFile, "utf-8"))?.version;
        return typeof version === "string" ? version : null;
    }

    /** runs fn holding the panel's operation lock (install, restart,
     * uninstall, backup and restore exclude each other) */
    public async withPanelOperation<T>(panelId: string, fn: () => Promise<T>): Promise<T> {
        return this.locked(requirePanelId(panelId), fn);
    }

    /** runs `listener` when an uninstall deletes a panel's data; returns the
     * unsubscribe, which the subscriber calls when it is disposed */
    public onPanelDataDeleted(listener: (panelId: string) => void | Promise<void>): () => void {
        this.dataDeletedListeners.add(listener);
        return () => this.dataDeletedListeners.delete(listener);
    }

    public async uninstallPanel(panelId: string, options?: { deleteData?: boolean }): Promise<UninstallResult> {
        const cleanId = requirePanelId(panelId);
        return this.locked(cleanId, async () => {
            await this.services.stopService(cleanId);
            // the panel's workloads by the ownership ledger: a name is not proof of ownership
            await this.workloads.stopPanelWorkloads(cleanId);

            const panelDir = path.join(this.panelsDir, cleanId);
            if (fs.existsSync(panelDir)) {
                // uninstall removes the code, not the user's data; the workload
                // is already stopped and its exit observed above
                await fs.promises.rm(panelDir, { recursive: true, force: true });
            }
            // disabling is about the copy here: one added again runs. Once its
            // code is gone, so a delete that fails leaves it disabled
            this.services.disabled.set(cleanId, false);
            // Uninstall removes code, not user data by default. Config, files
            // and vault entries remain in their restricted stores for a later
            // reinstall. a removed panel stops authenticating immediately: its
            // scoped token is revoked, not left lingering in the vault
            this.services.revokePanel(cleanId);
            // the packages only this panel used go with it; the panel is gone
            // either way, so a failure here is the result's warning, not the
            // uninstall's failure
            const failures = await this.packages.releasePackagesOf(cleanId).catch((err: Error) => [err?.message ?? String(err)]);
            const result: UninstallResult = {};
            if (failures.length > 0) {
                result.packagesWarning = t("panels.packagesLeft", { panel: cleanId, reasons: failures.join("; ") });
                logger.error(`[engine] ${result.packagesWarning}`);
            }

            if (options?.deleteData === true) {
                // explicit opt-in: the panel's config document, workspace files
                // and vault entries are deleted with the code
                await fs.promises.rm(path.join(this.configsDir, this.configName(cleanId)), { force: true });
                await fs.promises.rm(path.join(this.filesDir, panelFilesDirName(cleanId)), { recursive: true, force: true });
                this.credentialsStore.purge(cleanId);
                // what other owners keep about the panel (what it shares) goes
                // with its data, but never its backups; their failure is the uninstall's failure
                for (const listener of [...this.dataDeletedListeners]) {
                    await listener(cleanId);
                }
            }
            return result;
            // one that failed on its data is gone all the same
        }).finally(() => this.changed());
    }
}
