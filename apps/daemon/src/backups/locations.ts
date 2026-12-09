// The backup locations: this computer's own folder, every other paired
// computer's, and those someone added, which all paired computers share
// (peers). Which one a panel's backups go to is each computer's own. What
// signs in to an added location is in this computer's vault: one added
// elsewhere is asked for there, computer to computer, and kept. A storage
// device is used only by the computer it's in, while it's plugged in: the one
// it was added on, or the one it was used on since (a lost computer's drive).
// Every change is the user's, made in the shell (the RPC needs host authority).
import * as crypto from "crypto";
import * as path from "path";
import type { PaperCraneEngine } from "../engine/index";
import { ErrorCode } from "../core/protocol";
import { logger } from "../core/logger";
import { isRecord, unrefTimer } from "../core/storage";
import type { Peers } from "../peers/peers";
import { RpcError, invalidParams } from "../rpc/errors";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { SerialQueue } from "@mileniumhq/paperapi/serialQueue";
import { isComputerLocationId } from "@mileniumhq/paperapi/protocol";
import type { BackupLocation, FoundDrive, NewBackupLocation } from "@mileniumhq/paperapi/backups";
import type { ComputerIcon } from "@mileniumhq/paperapi";
import {
    BACKUP_VAULT_OWNER,
    LOCAL_LOCATION_ID,
    LOCATION_LABEL_MAX,
    MAX_LOCATIONS,
    BackupConfigUnreadableError,
    parseLocation,
    readBackupConfig,
    recoverBackupConfig,
    writeBackupConfig,
    type BackupConfig,
    type StoredLocation,
} from "./config";
import type { Shelf } from "./catalog";
import { forgetAccessToken } from "./cloudToken";
import { DriveBackupStore, GOOGLE_ENDPOINTS, type DriveEndpoints } from "./driveStore";
import { DROPBOX_ENDPOINTS, DropboxBackupStore, type DropboxEndpoints } from "./dropboxStore";
import { DeviceBackupStore, driveAway, driveIdAt, findDrive, holdsBackups, markDrive } from "./deviceStore";
import { devices, type DeviceWatch } from "../system/devices";
import { LocalBackupStore } from "./localStore";
import { MICROSOFT_ENDPOINTS, OneDriveBackupStore, type OneDriveEndpoints } from "./oneDriveStore";
import { PeerBackupStore } from "./peerStore";
import { normalizeS3Prefix, S3BackupStore } from "./s3Store";
import type { BackupStore, BackupUsage } from "./types";

const ASK_AGAIN_MS = 60_000;

/** what signs in to each kind of location */
const SECRETS = { device: [], s3: ["secret-key"], gdrive: ["client-secret", "refresh-token"], onedrive: ["refresh-token"], dropbox: ["refresh-token"] } as const satisfies Record<StoredLocation["kind"], readonly string[]>;

/** where the cloud services answer; a test's are its own */
export interface CloudEndpoints {
    gdrive: DriveEndpoints;
    onedrive: OneDriveEndpoints;
    dropbox: DropboxEndpoints;
}
const CLOUD_ENDPOINTS: CloudEndpoints = { gdrive: GOOGLE_ENDPOINTS, onedrive: MICROSOFT_ENDPOINTS, dropbox: DROPBOX_ENDPOINTS };

const newRev = () => crypto.randomBytes(8).toString("hex");

/** what the locations need of the paired computers */
export type LocationPeers = Pick<Peers, "locations" | "knowsLocation" | "putLocation" | "removeLocation" | "askComputer" | "computers" | "group" | "on">;

/** an added location that's signed in to */
type SignedInLocation = Exclude<StoredLocation, { kind: "device" }>;
type DeviceLocation = Extract<StoredLocation, { kind: "device" }>;

type Location = { id: typeof LOCAL_LOCATION_ID; kind: "local"; label: string; icon: ComputerIcon | undefined } | { id: string; kind: "computer"; label: string; icon: ComputerIcon } | StoredLocation;

export const conflict = (message: string) => new RpcError(ErrorCode.CONFLICT, message);
export const notFound = (message: string) => new RpcError(ErrorCode.NOT_FOUND, message);

function field(input: unknown, name: string, max: number, label: string, optional = false): string {
    const value = isRecord(input) ? input[name] : undefined;
    if (value === undefined && optional) return "";
    if (typeof value !== "string") {
        throw invalidParams(`${label} is invalid.`);
    }
    const trimmed = value.trim();
    if (!optional && !trimmed) {
        throw invalidParams(`${label} is required.`);
    }
    if (value.length > max) {
        throw invalidParams(`${label} must be at most ${max} characters.`);
    }
    return trimmed;
}

export class BackupLocations {
    private readonly configFile: string;
    private readonly endpoints: CloudEndpoints;
    private readonly configWrites = new SerialQueue();
    private readonly catchUps = new SerialQueue();
    /** what each location's records are remembered by */
    private readonly keys = new Map<string, object>();
    private peers: LocationPeers | null = null;
    private asking: ReturnType<typeof setTimeout> | null = null;
    private readonly listeners = new Set<(panelId: string | null) => void>();

    constructor(
        private readonly engine: PaperCraneEngine,
        /** <data dir>/backups */
        private readonly root: string,
        private readonly workDir: string,
        endpoints: Partial<CloudEndpoints> = {},
        private readonly watch: DeviceWatch = devices,
    ) {
        this.endpoints = { ...CLOUD_ENDPOINTS, ...endpoints };
        this.configFile = path.join(root, "destinations.json");
    }

    /** the paired computers, whose locations these are too */
    usePeers(peers: LocationPeers): void {
        this.peers = peers;
        let before = "";
        const settle = () => {
            const now = JSON.stringify([peers.locations(), peers.computers().find((computer) => computer.isThis)?.name, peers.group()]);
            if (now !== before) this.changed(null);
            before = now;
            void this.catchUp();
        };
        peers.on("change", settle);
    }

    /** the daemon runs: what was missed while it didn't is caught up on */
    start(): void {
        void this.catchUp();
    }

    stop(): void {
        if (this.asking) clearTimeout(this.asking);
        this.asking = null;
    }

    /** hears that the locations changed (null), or where one panel's backups go */
    onChanged(listener: (panelId: string | null) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private changed(panelId: string | null): void {
        for (const listener of [...this.listeners]) listener(panelId);
    }

    private shared(): LocationPeers {
        if (!this.peers) throw conflict("The Paperboard Server is still starting. Try again in a moment");
        return this.peers;
    }

    private config(): BackupConfig {
        return readBackupConfig(this.configFile);
    }

    /** read-modify-write of the locations file, one at a time */
    private mutate<T>(fn: (config: BackupConfig) => Promise<T> | T): Promise<T> {
        return this.configWrites.run(async () => {
            const config = this.config();
            const result = await fn(config);
            await writeBackupConfig(this.configFile, config);
            return result;
        });
    }

    /** null when the locations file reads fine (or does not exist yet);
     * otherwise why it cannot be used. Every other locations call refuses
     * until recover sets the file aside. */
    problem(): string | null {
        try {
            this.config();
            return null;
        } catch (err) {
            if (err instanceof BackupConfigUnreadableError) return err.message;
            throw err;
        }
    }

    /** the explicit recovery from an unreadable locations file: it is kept
     * under a new name and panels choose a location again. Backups at the
     * locations are untouched. */
    async recover(): Promise<{ keptAs: string }> {
        const kept = await this.configWrites.run(() => ({ keptAs: recoverBackupConfig(this.configFile) }));
        this.changed(null);
        void this.catchUp();
        return kept;
    }

    // ─── Keeping up with the other computers ────────────────────────────

    /**
     * Brings this computer up to date with the shared locations: one added
     * here before v0.5 joins them, what signs in to a new or changed one is
     * asked for on the computers that have it, and what signed in to one that
     * is gone is forgotten. Tried again while something is missing.
     */
    private catchUp(): Promise<void> {
        return this.catchUps.run(async () => {
            let missing = false;
            try {
                const peers = this.shared();
                let config = this.config();
                // TODO(remove after v0.6): locations from before they were shared
                if (config.added.length > 0) {
                    for (const location of config.added) if (!peers.knowsLocation(location.id)) peers.putLocation(location);
                    config = await this.mutate((current) => {
                        for (const { id, rev } of current.added) current.held[id] = rev;
                        current.added = [];
                        return current;
                    });
                }
                const listed = peers.locations();
                const gone = Object.keys(config.held).filter((id) => !listed.some((location) => location.id === id));
                for (const id of gone) this.forgetSecrets(id);
                if (gone.length > 0) await this.mutate((current) => { for (const id of gone) delete current.held[id]; });
                for (const location of listed) {
                    if (location.kind !== "device" && config.held[location.id] !== location.rev && !(await this.receiveSecrets(location))) missing = true;
                }
            } catch (err) {
                // quiet: an unreadable file is shown in Settings, and the rest is tried again below
                logger.warn("[backups] the shared locations weren't brought up to date:", errorMessage(err));
                missing = true;
            }
            if (this.asking) clearTimeout(this.asking);
            this.asking = missing && this.peers ? setTimeout(() => void this.catchUp(), ASK_AGAIN_MS) : null;
            if (this.asking) unrefTimer(this.asking);
        });
    }

    /** asks the other computers for what signs in to a location; false when none that has it answered */
    private async receiveSecrets(location: SignedInLocation): Promise<boolean> {
        const peers = this.shared();
        for (const computer of peers.group()) {
            try {
                const { answer } = await peers.askComputer(computer.id, "backup:location-secrets", { locationId: location.id });
                const { rev, secrets } = (answer ?? {}) as { rev?: unknown; secrets?: unknown };
                const names = SECRETS[location.kind];
                if (rev !== location.rev || !isRecord(secrets) || names.some((name) => typeof secrets[name] !== "string" || !secrets[name])) continue;
                for (const name of names) this.engine.setSecret(`${location.id}.${name}`, secrets[name] as string, BACKUP_VAULT_OWNER);
                forgetAccessToken(location.id);
                await this.mutate((config) => { config.held[location.id] = location.rev; });
                return true;
            } catch (err) {
                // quiet: another computer may have it, and a location used without it says so
                logger.debug(`[backups] ${computer.name} wasn't asked how to sign in to ${location.label}:`, errorMessage(err));
            }
        }
        return false;
    }

    /** what signs in to a location, for another paired computer; none while this one doesn't have it either */
    secretsFor(locationId: string): { rev: string; secrets: Record<string, string> } {
        const location = this.shared().locations().find((l) => l.id === locationId);
        const rev = this.config().held[locationId];
        if (!location || location.kind === "device" || rev === undefined) throw notFound("This computer doesn't have that backup location's sign-in");
        return { rev, secrets: Object.fromEntries(SECRETS[location.kind].map((name) => [name, this.secret(location, name)])) };
    }

    // ─── The locations ──────────────────────────────────────────────────

    /** every location there is to choose, this computer's own first */
    private all(): Location[] {
        const computers = this.shared().group().map(({ id, name, icon }) => ({ id, kind: "computer" as const, label: name, icon }));
        const own = this.shared().computers().find((computer) => computer.isThis)!;
        return [{ id: LOCAL_LOCATION_ID, kind: "local", label: own.name, icon: own.icon }, ...computers.sort((a, b) => a.label.localeCompare(b.label)), ...this.shared().locations().sort((a, b) => a.label.localeCompare(b.label))];
    }

    private find(id: string): Location {
        const found = this.all().find((l) => l.id === id);
        if (!found) throw notFound(isComputerLocationId(id) ? "The computer these backups go to isn't paired anymore. Choose another location" : "That backup location was removed. Choose another one");
        return found;
    }

    private added(id: string): StoredLocation {
        const found = this.shared().locations().find((l) => l.id === id);
        if (!found) throw notFound("That backup location was removed");
        return found;
    }

    private secret(location: SignedInLocation, name: string): string {
        const { found, value } = this.engine.getSecret(`${location.id}.${name}`, BACKUP_VAULT_OWNER);
        if (!found || !value) throw new Error(`This computer is missing what signs in to ${location.label}. Remove the location and add it again`);
        return value;
    }

    private async store(location: Location): Promise<BackupStore> {
        if (location.kind === "local") return new LocalBackupStore(path.join(this.root, "panels"));
        if (location.kind === "computer") return new PeerBackupStore(this.shared(), location.id, location.label);
        if (location.kind === "device") return this.deviceStore(location);
        if (this.config().held[location.id] !== location.rev) {
            await this.catchUp();
            if (this.config().held[location.id] !== location.rev) throw new Error(`This computer hasn't been given what signs in to ${location.label}. Turn on the computer it was added on`);
        }
        return this.open(location);
    }

    /** this computer's id, as the paired computers know it */
    private ownId(): string {
        return this.shared().computers().find((computer) => computer.isThis)!.id;
    }

    private isHere(location: DeviceLocation): boolean {
        return location.device.computer === this.ownId();
    }

    /** a drive this computer doesn't use, said as where it is */
    private elsewhere(location: DeviceLocation): RpcError {
        const computer = this.shared().group().find((c) => c.id === location.device.computer);
        return conflict(computer
            ? `${location.label} is ${computer.name}'s, so only ${computer.name} backs up to it`
            : `${location.label} was added on a removed computer. Plug it into one of yours and select Use Here in Settings › Backups`);
    }

    /** the drive's store, where it's plugged in now */
    private async deviceStore(location: DeviceLocation): Promise<DeviceBackupStore> {
        if (!this.isHere(location)) throw this.elsewhere(location);
        const mount = await findDrive(this.watch, location.device.driveId);
        if (!mount) throw driveAway(location.label);
        return new DeviceBackupStore(this.watch, location.label, location.device.driveId, mount);
    }

    private open(location: SignedInLocation, secrets: { read(name: string): string; keep(name: string, value: string): void } = this.vaultOf(location)): BackupStore {
        const { read, keep } = secrets;
        switch (location.kind) {
            case "s3":
                return new S3BackupStore(location.s3, { secretAccessKey: read("secret-key") });
            case "gdrive":
                return new DriveBackupStore(location.id, location.drive, { clientSecret: read("client-secret"), refreshToken: read("refresh-token") }, this.endpoints.gdrive);
            case "onedrive":
                // a new refresh token is this computer's own: the one it replaces keeps working for the others
                return new OneDriveBackupStore(location.id, location.oneDrive, { refreshToken: read("refresh-token"), onRefreshToken: (token) => keep("refresh-token", token) }, this.endpoints.onedrive);
            case "dropbox":
                return new DropboxBackupStore(location.id, location.dropbox, { refreshToken: read("refresh-token") }, this.endpoints.dropbox);
        }
    }

    private vaultOf(location: SignedInLocation) {
        return {
            read: (name: string) => this.secret(location, name),
            keep: (name: string, value: string) => this.engine.setSecret(`${location.id}.${name}`, value, BACKUP_VAULT_OWNER),
        };
    }

    private summary(location: Location): BackupLocation {
        const { id, kind } = location;
        switch (kind) {
            case "local":
                return { id, kind, label: location.label, icon: location.icon, detail: path.join(this.root, "panels"), removable: false, usable: true };
            case "computer":
                return { id, kind, label: location.label, icon: location.icon, detail: "Its own backups folder", removable: false, usable: true };
            case "device": {
                const computer = this.isHere(location) ? "This computer" : (this.shared().group().find((c) => c.id === location.device.computer)?.name ?? "A removed computer");
                return { id, kind, label: location.label, detail: `${computer}'s storage device`, removable: true, usable: this.isHere(location) };
            }
            case "s3":
                return { id, kind, label: location.label, detail: `${location.s3.bucket}${location.s3.prefix ? `/${location.s3.prefix.replace(/\/$/, "")}` : ""} at ${new URL(location.s3.endpoint).host}`, removable: true, usable: true };
            case "gdrive":
                return { id, kind, label: location.label, detail: "Google Drive, Paperboard Backups folder", removable: true, usable: true };
            case "onedrive":
                return { id, kind, label: location.label, detail: "OneDrive, Apps › Paperboard folder", removable: true, usable: true };
            case "dropbox":
                return { id, kind, label: location.label, detail: "Dropbox, Paperboard Backups folder", removable: true, usable: true };
        }
    }

    list(): BackupLocation[] {
        // an unreadable file refuses this too: choices made over it would be lost
        this.config();
        return this.all().map((l) => this.summary(l));
    }

    async usage(locationId: string): Promise<BackupUsage> {
        const store = await this.store(this.find(locationId));
        const [files, available] = await Promise.all([store.list(""), store.available()]);
        return { used: files.reduce((sum, file) => sum + file.size, 0), available };
    }

    private saveSecrets(locationId: string, secrets: Array<[string, string]>): void {
        for (const [name, value] of secrets) this.engine.setSecret(`${locationId}.${name}`, value, BACKUP_VAULT_OWNER);
    }

    async add(input: NewBackupLocation): Promise<BackupLocation> {
        const label = field(input, "label", LOCATION_LABEL_MAX, "Name");
        const common = { id: `d-${crypto.randomBytes(6).toString("hex")}`, label, rev: newRev() };
        if (input?.kind === "device") return this.addDrive(common, field(input, "deviceId", 64, "Device ID"));
        let location: SignedInLocation;
        const secrets: Array<[string, string]> = [];
        if (input?.kind === "s3") {
            location = {
                ...common,
                kind: "s3",
                s3: {
                    endpoint: field(input, "endpoint", 512, "S3 endpoint"),
                    region: field(input, "region", 64, "Region"),
                    bucket: field(input, "bucket", 63, "Bucket name"),
                    prefix: normalizeS3Prefix(field(input, "prefix", 256, "Folder prefix", true)),
                    accessKeyId: field(input, "accessKeyId", 256, "Access key ID"),
                    pathStyle: input.pathStyle === true,
                },
            };
            secrets.push(["secret-key", field(input, "secretAccessKey", 1024, "Secret access key")]);
        } else if (input?.kind === "gdrive") {
            location = { ...common, kind: "gdrive", drive: { clientId: field(input, "clientId", 512, "Client ID"), folderId: "" } };
            secrets.push(["client-secret", field(input, "clientSecret", 1024, "Client secret")], ["refresh-token", field(input, "refreshToken", 2048, "Refresh token")]);
        } else if (input?.kind === "onedrive") {
            location = { ...common, kind: "onedrive", oneDrive: { clientId: field(input, "clientId", 512, "Client ID"), driveId: "" } };
            secrets.push(["refresh-token", field(input, "refreshToken", 8192, "Refresh token")]);
        } else if (input?.kind === "dropbox") {
            location = { ...common, kind: "dropbox", dropbox: { clientId: field(input, "clientId", 512, "Client ID"), accountId: "" } };
            secrets.push(["refresh-token", field(input, "refreshToken", 8192, "Refresh token")]);
        } else {
            throw invalidParams("Unsupported backup location type.");
        }
        const room = () => {
            if (this.shared().locations().length >= MAX_LOCATIONS) throw conflict(`Paperboard keeps at most ${MAX_LOCATIONS} backup locations`);
        };
        room();
        this.saveSecrets(location.id, secrets);
        try {
            const store = this.open(location);
            if (location.kind === "gdrive") location.drive.folderId = await (store as DriveBackupStore).createFolder();
            else if (location.kind === "onedrive") location.oneDrive.driveId = await (store as OneDriveBackupStore).driveId();
            else if (location.kind === "dropbox") location.dropbox.accountId = await (store as DropboxBackupStore).accountId();
            await this.open(location).check();
            const made = parseLocation(location);
            if (!made) throw invalidParams("The location has a setting that is too long");
            room();
            // held before it is shared, so nobody is asked for what is here
            await this.mutate((config) => { config.held[made.id] = made.rev; });
            this.shared().putLocation(made);
            return this.summary(made);
        } catch (err) {
            this.forgetSecrets(location.id);
            throw err;
        }
    }

    /** a storage device of this computer: it's given an id, kept on it, by which it's known from then on */
    private async addDrive(common: { id: string; label: string; rev: string }, deviceId: string): Promise<BackupLocation> {
        const device = (await this.watch.present()).find((d) => d.id === deviceId);
        if (!device) throw notFound("That device isn't plugged in anymore");
        const driveId = await markDrive(device.mount);
        const added = () => {
            const locations = this.shared().locations();
            if (locations.length >= MAX_LOCATIONS) throw conflict(`Paperboard keeps at most ${MAX_LOCATIONS} backup locations`);
            const same = locations.find((l) => l.kind === "device" && l.device.driveId === driveId);
            if (same) throw conflict(`${device.name} is a backup location already, as ${same.label}`);
        };
        added();
        const location: DeviceLocation = { ...common, kind: "device", device: { computer: this.ownId(), driveId } };
        await new DeviceBackupStore(this.watch, location.label, driveId, device.mount).check();
        added();
        this.shared().putLocation(location);
        return this.summary(location);
    }

    /**
     * The drives plugged in here that hold backups but aren't a location this
     * computer uses: one a lost computer backed up to, or one from before a
     * fresh start. One whose backups are all gone, or that never held one,
     * isn't offered. Each says the location it is already (another
     * computer's), or null when it's none.
     */
    async found(): Promise<FoundDrive[]> {
        const locations = this.shared().locations();
        const found: FoundDrive[] = [];
        for (const device of await this.watch.present()) {
            try {
                const driveId = await driveIdAt(device.mount);
                if (!driveId) continue;
                const known = locations.find((l): l is DeviceLocation => l.kind === "device" && l.device.driveId === driveId);
                // one used here already isn't read for its backups
                if ((known && this.isHere(known)) || !(await holdsBackups(device.mount))) continue;
                found.push({ deviceId: device.id, name: device.name, location: known ? this.summary(known) : null });
            } catch (err) {
                // a drive this computer isn't allowed into (someone else's) offers nothing
                if (["EACCES", "EPERM"].includes(errorCode(err) ?? "")) continue;
                throw err;
            }
        }
        return found;
    }

    /** A drive another computer used, plugged in here now: this computer uses it from now on, as the same location with the same backups. */
    async useHere(locationId: string): Promise<BackupLocation> {
        const location = this.added(locationId);
        if (location.kind !== "device") throw invalidParams("Only a storage device can be used on another computer");
        if (this.isHere(location)) return this.summary(location);
        const mount = await findDrive(this.watch, location.device.driveId);
        if (!mount) throw notFound(`${location.label} isn't plugged into this computer`);
        await new DeviceBackupStore(this.watch, location.label, location.device.driveId, mount).check();
        const now = this.added(locationId);
        if (now.kind !== "device" || now.device.driveId !== location.device.driveId) throw conflict("That location changed meanwhile");
        const moved: DeviceLocation = { ...now, rev: newRev(), device: { ...now.device, computer: this.ownId() } };
        this.shared().putLocation(moved);
        return this.summary(moved);
    }

    /**
     * Signs an existing cloud location in again (its sign-in expired or was
     * revoked). The location keeps its id and its folder, so the backups
     * already there stay listed: the new sign-in is proven against that folder
     * before it replaces the saved one, and a different account is refused
     * with the old sign-in left in place.
     */
    async reconnect(locationId: string, input: unknown): Promise<BackupLocation> {
        const location = this.added(locationId);
        if (location.kind === "s3") throw invalidParams("A bucket has no sign-in. Remove it and add it again with its new key");
        if (location.kind === "device") throw invalidParams("A storage device has no sign-in");
        const clientId = field(input, "clientId", 512, "Client ID");
        const secrets: Record<string, string> = { "refresh-token": field(input, "refreshToken", 8192, "Refresh token") };
        if (location.kind === "gdrive") secrets["client-secret"] = field(input, "clientSecret", 1024, "Client secret");
        const signedIn = (was: SignedInLocation): SignedInLocation => {
            switch (was.kind) {
                case "s3": return was;
                case "gdrive": return { ...was, drive: { ...was.drive, clientId } };
                case "onedrive": return { ...was, oneDrive: { ...was.oneDrive, clientId } };
                case "dropbox": return { ...was, dropbox: { ...was.dropbox, clientId } };
            }
        };
        // a stand-in id keeps the proof's access token out of the location's cache
        const proof = { ...signedIn(location), id: `${location.id}.reconnect` };
        try {
            await this.open(proof, { read: (name) => secrets[name]!, keep: (name, value) => { secrets[name] = value; } }).check();
        } finally {
            forgetAccessToken(proof.id);
        }
        const rev = newRev();
        const previous = SECRETS[location.kind].map((name) => [name, this.engine.getSecret(`${location.id}.${name}`, BACKUP_VAULT_OWNER)] as const);
        this.saveSecrets(location.id, Object.entries(secrets));
        const before = this.config().held[location.id];
        try {
            await this.mutate((config) => { config.held[location.id] = rev; });
            const now = this.added(locationId);
            if (now.kind === "device") throw conflict("That location changed meanwhile");
            this.shared().putLocation({ ...signedIn(now), rev });
        } catch (err) {
            // the vault goes back to what it held: the old value, or nothing
            for (const [name, { found, value }] of previous) {
                if (found && value) this.engine.setSecret(`${location.id}.${name}`, value, BACKUP_VAULT_OWNER);
                else this.engine.deleteSecret(`${location.id}.${name}`, BACKUP_VAULT_OWNER);
            }
            await this.mutate((config) => {
                if (before === undefined) delete config.held[location.id];
                else config.held[location.id] = before;
            });
            throw err;
        } finally {
            forgetAccessToken(location.id);
        }
        return this.summary(this.added(locationId));
    }

    private forgetSecrets(locationId: string): void {
        for (const name of Object.values(SECRETS).flat()) this.engine.deleteSecret(`${locationId}.${name}`, BACKUP_VAULT_OWNER);
        forgetAccessToken(locationId);
        this.keys.delete(locationId);
    }

    /** takes a location off every computer's list; backups already there stay where they are */
    async remove(locationId: string): Promise<void> {
        if (locationId === LOCAL_LOCATION_ID) throw invalidParams("The computer's own folder is built in and cannot be removed");
        if (isComputerLocationId(locationId)) throw invalidParams("A computer is a location as long as it is paired. Remove the computer instead");
        this.added(locationId);
        this.shared().removeLocation(locationId);
        // what signed in to it, and the choices of it, go with it
        await this.catchUp();
    }

    /** where the panel's backups go, or one target's; null clears the choice */
    async setForPanel(panelId: string, target: string | null, locationId: string | null): Promise<void> {
        this.engine.installedPanelVersion(panelId); // refuses a panel that is not installed
        if (locationId !== null) {
            const location = this.find(locationId);
            if (location.kind === "device" && !this.isHere(location)) throw this.elsewhere(location);
        }
        await this.mutate((config) => {
            const targets = (config.targets[panelId] ??= {});
            if (locationId === null) {
                if (target === null) delete config.panels[panelId];
                else delete targets[target];
            } else {
                if (target !== null) targets[target] = locationId;
                // the first choice is the panel's too: its other targets start out with it
                if (target === null || !config.panels[panelId]) config.panels[panelId] = locationId;
            }
            if (Object.keys(targets).length === 0) delete config.targets[panelId];
        });
        this.changed(panelId);
    }

    private chosen(panelId: string, target: string | null): Location | null {
        const config = this.config();
        const id = (target === null ? undefined : config.targets[panelId]?.[target]) ?? config.panels[panelId];
        // a removed location is no location
        return id ? (this.all().find((location) => location.id === id) ?? null) : null;
    }

    /** the location the target's backups go to; null until the user chooses one */
    forPanel(panelId: string, target: string | null): BackupLocation | null {
        const location = this.chosen(panelId, target);
        return location && this.summary(location);
    }

    /** where the target's backups go, as the catalog works with it */
    async shelfFor(panelId: string, target: string | null): Promise<Shelf> {
        const location = this.chosen(panelId, target);
        if (!location) throw conflict("No backup location chosen for this panel");
        return this.shelf(location);
    }

    /** a location by its id, as the catalog works with it */
    async shelfAt(locationId: string): Promise<Shelf> {
        return this.shelf(this.find(locationId));
    }

    private async shelf(location: Location): Promise<Shelf> {
        const store = await this.store(location);
        let key = this.keys.get(location.id);
        if (!key) this.keys.set(location.id, (key = {}));
        return { store, key, workDir: this.workDir };
    }

    /** this computer's own folder, for another one's backups */
    own(): LocalBackupStore {
        return new LocalBackupStore(path.join(this.root, "panels"));
    }
}
