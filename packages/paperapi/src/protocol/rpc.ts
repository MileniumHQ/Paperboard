// The daemon's RPC, declared once: each action's params shape (checked by the
// daemon before its handler runs) and its typed result.
import { isComputerIcon } from "../computerIcon";
import { shape, type ObjectOf, type ObjectShape, type Shape } from "../shape";
import type { WidgetDeclaration } from "../widgetManifest";
import type { EndpointDeclarations, EndpointOwner } from "../endpointManifest";
import type { BackupFolder, BackupLocation, BackupLocationUsage, BackupsAtLocation, BackupProgress, BackupRecord, FoundDrive, NewBackupLocation } from "../backups";
import type { PortClaim, PortPolicy } from "../ports";
import type { PanelProblem } from "../problemShape";
import type { PaperSymbol, GpuInfo, IdentityPart, UsageReport } from "../system";
import type { Device } from "../devices";
import type { ListedFileEntry } from "../file";
import type { InstalledPackageRecord, PendingPackageUpdate } from "../package";
import type { BlockInfo, BlockProjectInfo } from "../blocks";
import type { BlockSchema } from "../blocksSchema";
import type { InvalidPanel } from "../panels";
import { LANGUAGES, type Language } from "../strings";
import { anyText, configPath, envMap, flag, id, InvalidParamsError, list, numeric, object, opt, panelId, readValue, text, typed } from "./fields";

/** The longest project picture: a data URL of a 256 KB server icon fits. */
export const MAX_PROJECT_IMAGE = 512 * 1024;
/** The longest label a backup someone makes may carry. */
export const BACKUP_LABEL_MAX = 100;
/** How a workload's input is encoded on its way in. */
export const INPUT_ENCODINGS = ["utf8", "utf16le"] as const;
/** Home's two arrangements, which every paired computer shows the same: a window's, and a phone's. */
export const HOME_LAYOUTS = ["window", "phone"] as const;
export type HomeLayoutName = (typeof HOME_LAYOUTS)[number];
/** The computer's own folder, the backup location every computer has. */
export const LOCAL_LOCATION_ID = "local";
/** the longest a backup location's name may be */
export const LOCATION_LABEL_MAX = 60;
/** what a backup target may be called: a panel's own id for it */
export const BACKUP_TARGET_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ADDED_LOCATION_ID_RE = /^d-[0-9a-f]{12}$/;
const COMPUTER_LOCATION_ID_RE = /^c-[0-9a-f]{16}$/;
// single-frame write cap: 16 MiB of parsed content is far past any
// legitimate panel state file; larger blobs ride file:download, which
// streams with its own cap instead of living twice in one JSON frame
const FILE_WRITE_MAX = 16 * 1024 * 1024;
// per-socket broadcast interest is bounded
const MAX_EVENT_SUBS = 512;

/** a location someone added, as against a computer */
export function isAddedLocationId(value: unknown): value is string {
    return typeof value === "string" && ADDED_LOCATION_ID_RE.test(value);
}

/** another paired computer's own folder, named by the computer's id */
export function isComputerLocationId(value: unknown): value is string {
    return typeof value === "string" && COMPUTER_LOCATION_ID_RE.test(value);
}

export function isLocationId(value: unknown): value is string {
    return value === LOCAL_LOCATION_ID || isAddedLocationId(value) || isComputerLocationId(value);
}

/** An installed panel, as the daemon lists it. */
export interface PanelManifest {
    id: string;
    name: string;
    base?: string;
    icon?: string;
    iconUrl?: string;
    downloadUrl?: string;
    description?: string;
    version?: string;
    /** the oldest Paperboard it runs on; an older computer installs, updates to and starts it only once its own Paperboard updates */
    minPaperboard?: string;
    publisher?: string;
    size?: string;
    updatedAt?: string;
    isInstalled?: boolean;
    isDevLink?: boolean;
    isLinked?: boolean;
    service?: string;
    autostart?: boolean;
    widgets?: WidgetDeclaration[];
    /** the online services it talks to, by id */
    endpoints?: EndpointDeclarations;
    // kept off the store; installs still update
    unlisted?: boolean;
    // "dev" = symlinked from a working tree; registry installs carry none
    installSource?: "dev";
    // why its service last failed or exited unasked, until it is ready again
    serviceError?: string;
    // this computer doesn't run it
    disabled?: boolean;
}

/** a shell this computer has, as terminalApi.shells() lists it */
export interface TerminalShell {
    /** the program; pass it as create()'s shell */
    path: string;
    /** what the user calls it ("zsh", "PowerShell 7") */
    name: string;
}

/** Where a panel's backups go, and its target's running backup, as the daemon answers them. */
export interface BackupStatusAnswer {
    location: BackupLocation | null;
    progress: BackupProgress | null;
}

export interface RpcOsFacts {
    osVersion?: string;
    distroId?: string;
    distroName?: string;
    flavor?: IdentityPart;
    machine?: IdentityPart;
    board?: string;
    operator?: IdentityPart;
    icon?: PaperSymbol;
}

// the .local name a computer says it answers to: a hint, kept only once its
// pinned certificate answers there; absent from an older daemon
export interface RpcNetworkFacts {
    mdnsName?: string;
}

export interface RpcSystemFacts extends RpcOsFacts, RpcNetworkFacts {
    hostname: string;
    os: string;
    arch: string;
}

export interface RpcPairingStatus {
    active: boolean;
    computers: Array<{ name?: string; pairedAt: string }>;
}

/** One fact every paired computer holds the same copy of: the newest wins. */
export interface SharedLine {
    /** what it is about ("computer/" and a certificate's fingerprint) */
    key: string;
    value: unknown;
    /** the computer that changed it last */
    by: string;
    /** counts past every line its writer knew */
    count: number;
    /** a line taken out is over for this life; only adding it anew starts the next */
    life: number;
    gone?: true;
}

/** One value a panel shares, and the change that made it so. */
export interface PanelLine {
    /** its field and name */
    key: string;
    value: unknown;
    by: string;
    /** past every count its writer knew */
    count: number;
}

/** What one panel shares, as one computer holds it. */
export interface PanelList {
    /** what this computer's changes are made as */
    self: string;
    lines: PanelLine[];
    /** by writer, how far its changes were heard */
    seen: Record<string, number>;
}

/** What a panel shares: each field's values by name. */
export type SharedValues = Record<string, Record<string, unknown>>;

/** A computer paired with this one: its certificate is who it is, its addresses only where. */
export interface PeerRecord {
    /** what it shows: the icon chosen for it, else the one its kind of computer has */
    icon: PaperSymbol;
    /** the icon someone chose for it; absent while it shows its kind's */
    customIcon?: PaperSymbol;
    id: string;
    name: string;
    host: string;
    address?: string;
    port: number;
    cert: string;
    /** what this computer signs in there with */
    token: string;
    /** whether it knows this computer too: one that is off hears of it once it's back */
    state: "pairing" | "paired" | "waiting";
    /** why it's waited for */
    error?: string;
}

const nothing = object({});
const computerSymbol: Shape<PaperSymbol> = {
    check: (value, at) => isComputerIcon(value) ? null : `Invalid parameter: ${at} must be a computer symbol`,
};
const tcpPort = (): Shape<number> => ({
    check: (value, at) => (Number.isInteger(value) && (value as number) > 0 && (value as number) <= 65535 ? null : `Invalid parameter: ${at} must be a port`),
});
const where = { host: text(256), address: opt(text(256)), port: tcpPort() };
const sharedLines = () => list(object({ key: text(256), value: typed<unknown>(), by: text(128), count: numeric(), life: numeric(), gone: opt(typed<true>()) }));
/** A panel's list as it travels. */
export const panelList = () => object({ self: text(128), lines: list(object({ key: text(256), value: typed<unknown>(), by: text(128), count: numeric() })), seen: shape.record(shape.number()) });
const supervisedId = () => text(128);
const appId = opt(text(128));
const panelFilter = opt(text(128));

// what a registry entry is named: a kind, a dot and the definition's id,
// optionally inside a project ("server1/command.kick-player").
// TODO(remove after v0.7): "template." is what a v0.5 panel still registers; the daemon accepts and drops it
const ENTRY_PATTERN = /^(?:(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/)?(?:type|command|value|event)|template)\.[a-z0-9][a-z0-9-]{0,63}$/;
const entry = (): Shape<string> => {
    const bounded = text(256);
    return {
        check: (value, at) =>
            bounded.check(value, at, false) ??
            (ENTRY_PATTERN.test(String(value)) ? null : `Parameter "${at}" must name a block entry ("kind.id" or "project/kind.id"), got "${value}"`),
    };
};

// a definition as the registry lists it; the Blocks panel reads it, the daemon only keeps it
const blockSchema = (): Shape<BlockSchema> => ({
    check: (v, at) => (v && typeof v === "object" ? null : `a block needs a "${at}" object`),
});

const locationId = (): Shape<string> => ({
    check: (value, at) => (isLocationId(value) ? null : `Invalid ${at}: ${JSON.stringify(value)}`),
});

const backupTarget = (): Shape<string> => ({
    check: (value, at) => (typeof value === "string" && BACKUP_TARGET_RE.test(value) ? null : `Invalid ${at}: ${JSON.stringify(value)}`),
});

// The event names a socket wants: a list of at most MAX_EVENT_SUBS.
const eventNames = (): Shape<string[]> => {
    const reading: Shape<string[]> & { read: (value: unknown) => string[] } = {
        check: (value, at) => {
            if (!Array.isArray(value)) return `Parameter "${at}" must be a list of event names`;
            return value.length > MAX_EVENT_SUBS ? `Too many event subscriptions (max ${MAX_EVENT_SUBS})` : null;
        },
        read: (value) => (Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : []),
    };
    return reading;
};

// a call that names a panel's backups: the panel, and which of its targets
const backupOf = {
    panelId: panelId(),
    target: shape.optional(backupTarget()),
};

// one of them, at its target's location or at one that is named
const backupAt = {
    ...backupOf,
    backupId: text(64),
    locationId: shape.optional(locationId()),
};

export interface RpcDefinition {
    readonly params: ObjectShape;
    /** host authority only: a panel's scoped credential is refused before its params are read */
    readonly host?: true;
    /** whether someone signed in through Paperboard Cloud may call it: "deny" for what mints
     *  credentials, pairs, changes trust or proxies; every action says, so a new one can't forget */
    readonly cloud: "allow" | "deny";
}

export const RPC = {
    // auth: the daemon answers these, and checks authority, before any other action
    "auth:pair-begin": { params: object({ request: shape.optional(shape.json()) }), cloud: "deny" },
    "auth:pair": { params: object({ finish: shape.optional(shape.json()), clientName: shape.optional(shape.json()) }), cloud: "deny" },
    "auth:verify": { params: object({ token: shape.optional(shape.json()) }), cloud: "allow" },
    "auth:scope": { params: object({ panelId: panelId() }), cloud: "allow" },
    // narrows this socket, for good, to what Paperboard Cloud may ask: a tunnel a Cloud session opens says it first
    "auth:cloud": { params: nothing, cloud: "allow" },
    // relayTo names the computer that serves the panel; "local" is this one
    "auth:panel-token": { params: object({ panelId: panelId(), relayTo: shape.optional(text(128)) }), cloud: "deny" },
    "auth:revoke-self": { params: nothing, cloud: "deny" },

    // the broadcast events this socket hears, replacing what it declared before; [] hears none
    "events:subscribe": { params: object({ events: eventNames() }), cloud: "allow" },

    // terminals
    "term:create": {
        params: object({ id: supervisedId(), cols: opt(numeric()), rows: opt(numeric()), env: opt(envMap()), cwd: opt(text(1024)), shell: opt(text(1024)) }),
        cloud: "allow",
    },
    "term:write": { params: object({ id: supervisedId(), data: text(65536, { empty: true }) }), cloud: "allow" },
    "term:resize": { params: object({ id: supervisedId(), cols: numeric(), rows: numeric() }), cloud: "allow" },
    "term:attach": { params: object({ id: supervisedId() }), cloud: "allow" },
    "term:shells": { params: nothing, cloud: "allow" },
    "term:exists": { params: object({ id: supervisedId() }), cloud: "allow" },
    "term:destroy": { params: object({ id: supervisedId() }), cloud: "allow" },

    // processes
    "process:run": {
        params: object({
            id: supervisedId(),
            command: text(),
            args: opt(list(anyText())),
            cwd: opt(text(1024)),
            env: opt(envMap()),
            stdin: shape.optional(shape.boolean()),
            inputEncoding: shape.optional(shape.oneOf(...INPUT_ENCODINGS)),
            consoleInput: shape.optional(shape.boolean()),
            important: shape.optional(shape.boolean()),
        }),
        cloud: "allow",
    },
    "process:write": { params: object({ id: supervisedId(), data: text(65536, { empty: true }) }), cloud: "allow" },
    "process:close-input": { params: object({ id: supervisedId() }), cloud: "allow" },
    "process:kill": { params: object({ id: supervisedId(), signal: opt(text(32)) }), cloud: "allow" },
    "process:exists": { params: object({ id: supervisedId() }), cloud: "allow" },
    "process:attach": { params: object({ id: supervisedId() }), cloud: "allow" },

    // a panel's files; an empty targetPath is the panel's root, where a path names nothing else
    "file:getPath": { params: object({ targetPath: text(1024, { empty: true }), appId }), cloud: "allow" },
    "file:exists": { params: object({ targetPath: text(1024, { empty: true }), appId }), cloud: "allow" },
    "file:write": { params: object({ targetPath: text(1024), content: text(FILE_WRITE_MAX, { empty: true }), appId }), cloud: "allow" },
    "file:read": { params: object({ targetPath: text(1024), appId }), cloud: "allow" },
    "file:delete": { params: object({ targetPath: text(1024), appId, folders: shape.optional(shape.boolean()) }), cloud: "allow" },
    "file:list": { params: object({ targetPath: text(1024, { empty: true }), appId }), cloud: "allow" },
    "file:createFolder": { params: object({ targetPath: text(1024), appId }), cloud: "allow" },
    "file:move": { params: object({ targetPath: text(1024), to: text(1024), appId }), cloud: "allow" },
    "file:clear": { params: object({ appId }), cloud: "allow" },
    "file:download": {
        params: object({
            downloadId: text(128),
            url: text(8192),
            targetPath: text(1024),
            appId,
            options: opt(object({ sha1: opt(anyText()), sha256: opt(anyText()), checksum: opt(object({ algorithm: anyText(), value: anyText() })) })),
        }),
        cloud: "allow",
    },

    // runtime packages
    "package:isInstalled": { params: object({ packageName: text(128), version: opt(text(64)) }), cloud: "allow" },
    "package:getIndex": { params: nothing, cloud: "allow" },
    "package:getPath": { params: object({ packageName: text(128) }), cloud: "allow" },
    "package:download": {
        params: object({ packageName: text(128), downloadId: text(128), sha256: opt(text(128)), allowDowngrade: flag() }),
        cloud: "allow",
    },
    "package:release": { params: object({ packageName: text(128) }), cloud: "allow" },
    "package:pending": { params: nothing, cloud: "allow" },

    // panels
    "panel:list": { params: nothing, cloud: "allow" },
    "service:count": { params: nothing, host: true, cloud: "allow" },
    "panel:install": {
        params: object({ panelId: panelId(), version: opt(text(64)), sha256: opt(text(128)), downloadId: opt(text(128)), allowDowngrade: flag(), ifUnused: flag() }),
        host: true,
        cloud: "allow",
    },
    "update:inUse": {
        params: object({
            panels: opt(list(object({ id: panelId(), version: opt(text(64)), sha256: opt(text(128)) }))),
            packages: opt(list(id())),
            downloadId: opt(text(128)),
        }),
        host: true,
        cloud: "allow",
    },
    "panel:uninstall": { params: object({ panelId: panelId(), deleteData: flag() }), cloud: "allow" },
    "panel:setEnabled": { params: object({ panelId: panelId(), enabled: shape.boolean(), stop: flag() }), host: true, cloud: "allow" },
    "panel:restartService": { params: object({ panelId: panelId() }), cloud: "allow" },
    "config:get": { params: object({ id: id(), path: opt(configPath()) }), cloud: "allow" },
    "config:set": { params: object({ id: id(), path: opt(configPath()), data: shape.optional(shape.json()) }), cloud: "allow" },
    "endpoints:get": { params: object({ owner: text(256), id: text(32) }), cloud: "allow" },
    "endpoints:list": { params: nothing, host: true, cloud: "allow" },
    "endpoints:set": { params: object({ owner: text(256), id: text(32), url: shape.nullable(text(1024)) }), host: true, cloud: "allow" },

    // this computer
    "system:ip": { params: nothing, cloud: "allow" },
    "system:info": { params: nothing, cloud: "allow" },
    "system:gpus": { params: nothing, cloud: "allow" },
    "system:usage": { params: nothing, cloud: "allow" },
    "system:pairing-start": { params: nothing, cloud: "deny" },
    "system:pairing-status": { params: nothing, cloud: "deny" },
    "system:pairing-cancel": { params: nothing, cloud: "deny" },
    "system:close-all": { params: nothing, host: true, cloud: "deny" },
    // the language the app that drives this computer shows: its words and its panels' services' follow it
    "system:language": { params: object({ language: shape.oneOf(...(Object.keys(LANGUAGES) as Language[])) }), host: true, cloud: "allow" },
    "devices:list": { params: nothing, cloud: "allow" },
    "devices:eject": { params: object({ id: id() }), cloud: "allow" },

    // the paired computers, as any panel sees them
    "computers:list": { params: nothing, cloud: "allow" },
    "shared:list": { params: object({ panelId: panelId() }), cloud: "allow" },
    "shared:set": { params: object({ panelId: panelId(), field: text(64), name: text(128), value: typed<unknown>() }), cloud: "allow" },
    // Paperboard's Home, the same on every paired computer: the layout itself is the app's to read
    "home:get": { params: nothing, host: true, cloud: "allow" },
    "home:set": { params: object({ layout: typed<HomeLayoutName>(), value: typed<unknown>() }), host: true, cloud: "allow" },

    // the paired computers. group, join, sync and call-back answer a computer that
    // paired here; the rest only this computer's own app
    "peer:list": { params: nothing, host: true, cloud: "deny" },
    "peer:invite": { params: nothing, host: true, cloud: "deny" },
    "peer:code-show": { params: nothing, host: true, cloud: "deny" },
    "peer:code-status": { params: nothing, host: true, cloud: "deny" },
    "peer:code-hide": { params: nothing, host: true, cloud: "deny" },
    "peer:keep": { params: object({ answer: object({ lines: sharedLines(), fresh: flag() }), cert: text(8192), ...where }), host: true, cloud: "deny" },
    // joined: the computer that took this one in before the pairing stopped, which is asked to forget it
    "peer:abandon": { params: object({ joined: opt(object({ cert: text(8192), ...where })) }), host: true, cloud: "deny" },
    "peer:set-icon": { params: object({ cert: opt(text(8192)), icon: shape.nullable(computerSymbol) }), host: true, cloud: "deny" },
    "peer:rename": { params: object({ cert: opt(text(8192)), name: text(256) }), host: true, cloud: "deny" },
    "peer:remove": { params: object({ cert: text(8192) }), host: true, cloud: "deny" },
    "peer:moved": { params: object({ cert: text(8192), ...where }), host: true, cloud: "deny" },
    "peer:group": { params: nothing, host: true, cloud: "deny" },
    "peer:join": { params: object({ from: text(8192), lines: sharedLines() }), host: true, cloud: "deny" },
    "peer:sync": { params: object({ lines: sharedLines() }), host: true, cloud: "deny" },
    "peer:panels": { params: object({ fingerprints: shape.record(shape.text()) }), host: true, cloud: "deny" },
    "peer:panel": { params: object({ panelId: panelId(), list: panelList() }), host: true, cloud: "deny" },
    "peer:call-back": { params: nothing, host: true, cloud: "deny" },
    "system:update": {
        params: object({ downloadUrl: opt(anyText()), sha256: opt(anyText()), version: opt(anyText()), signature: opt(anyText()) }),
        cloud: "deny",
    },

    // the vault
    "secrets:set": { params: object({ panelId: panelId(), name: anyText(), value: anyText() }), cloud: "allow" },
    "secrets:get": { params: object({ panelId: panelId(), name: shape.optional(shape.json()) }), cloud: "allow" },
    "secrets:delete": { params: object({ panelId: panelId(), name: shape.optional(shape.json()) }), cloud: "allow" },
    "secrets:list": { params: object({ panelId: panelId() }), cloud: "allow" },
    "secrets:purge": { params: object({ panelId: panelId() }), cloud: "allow" },

    // backups
    "backup:locations": { params: nothing, host: true, cloud: "allow" },
    "backup:locations-problem": { params: nothing, host: true, cloud: "allow" },
    "backup:locations-recover": { params: nothing, host: true, cloud: "allow" },
    "backup:location-usage": { params: object({ locationId: locationId() }), host: true, cloud: "allow" },
    "backup:location-add": { params: object({ location: typed<NewBackupLocation>() }), host: true, cloud: "allow" },
    "backup:location-reconnect": {
        params: object({ locationId: locationId(), clientId: anyText(), clientSecret: opt(anyText()), refreshToken: anyText() }),
        host: true,
        cloud: "allow",
    },
    "backup:location-remove": { params: object({ locationId: locationId() }), host: true, cloud: "allow" },
    "backup:locations-found": { params: nothing, host: true, cloud: "allow" },
    "backup:location-use-here": { params: object({ locationId: locationId() }), host: true, cloud: "allow" },
    "backup:location-secrets": { params: object({ locationId: locationId() }), host: true, cloud: "deny" },
    // this computer's own folder, for another computer's daemon to keep its backups in
    "backup:stored": { params: object({ prefix: text(256, { empty: true }) }), host: true, cloud: "allow" },
    "backup:stored-folder": { params: object({ name: text(256) }), host: true, cloud: "allow" },
    "backup:stored-remove": { params: object({ name: text(256) }), host: true, cloud: "allow" },
    "backup:panel-location-set": { params: object({ ...backupOf, locationId: shape.nullable(locationId()) }), host: true, cloud: "allow" },
    "backup:status": { params: object(backupOf), cloud: "allow" },
    "backup:progress": { params: object({ panelId: panelId() }), cloud: "allow" },
    "backup:create": { params: object({ ...backupOf, label: opt(text(BACKUP_LABEL_MAX)) }), cloud: "allow" },
    "backup:list": { params: object(backupOf), cloud: "allow" },
    "backup:everywhere": { params: object({ panelId: opt(panelId()) }), cloud: "allow" },
    "backup:contents": { params: object({ ...backupAt, folder: text(4096, { empty: true }) }), cloud: "allow" },
    "backup:copy": {
        params: object({
            ...backupAt,
            into: text(4096),
            paths: opt(shape.list(text(4096, { empty: true }))),
            as: shape.oneOf("files", "archive"),
            exists: shape.oneOf("replace", "keep-both"),
            name: opt(text(200)),
        }),
        cloud: "allow",
    },
    "backup:restore": { params: object({ ...backupOf, backupId: text(64), from: opt(object({ target: opt(backupTarget()), locationId: locationId() })) }), cloud: "allow" },
    "backup:delete": { params: object(backupAt), cloud: "allow" },

    // ports
    "ports:claim": {
        params: object({ panelId: panelId(), name: typed<unknown>(), label: typed<unknown>(), protocol: typed<unknown>(), preferred: typed<unknown>(), count: shape.optional(typed<unknown>()) }),
        cloud: "allow",
    },
    // TODO(remove after v0.6): a v0.5 panel calls it after its claim on every start
    "ports:prepare": { params: object({ panelId: panelId(), name: shape.optional(typed<unknown>()) }), cloud: "allow" },
    "ports:release": { params: object({ panelId: panelId(), name: shape.optional(typed<unknown>()) }), cloud: "allow" },
    "ports:check": {
        params: object({ panelId: panelId(), name: typed<unknown>(), label: typed<unknown>(), protocol: typed<unknown>(), port: typed<unknown>(), count: shape.optional(typed<unknown>()) }),
        cloud: "allow",
    },
    "ports:list": { params: object({ panelId: panelId() }), cloud: "allow" },
    "ports:all": { params: nothing, host: true, cloud: "allow" },
    "ports:policy-set": { params: object({ policy: shape.optional(typed<unknown>()) }), host: true, cloud: "allow" },

    // problems
    "problems:report": {
        params: object({ panelId: panelId(), key: shape.optional(typed<unknown>()), title: shape.optional(typed<unknown>()), message: shape.optional(typed<unknown>()) }),
        cloud: "allow",
    },
    "problems:clear": { params: object({ panelId: panelId(), key: shape.optional(typed<unknown>()) }), cloud: "allow" },
    "problems:clear-prefix": { params: object({ panelId: panelId(), prefix: shape.optional(typed<unknown>()) }), cloud: "allow" },
    "problems:list": { params: object({ panelId: panelId() }), cloud: "allow" },
    "problems:every": { params: nothing, host: true, cloud: "allow" },

    // a panel's page says, on its own connection, that it is open; it counts until that connection closes
    "pages:open": { params: object({ panelId: panelId() }), cloud: "allow" },

    // Blocks
    "blocks:register-set": { params: object({ panelId: panelId(), entries: list(object({ entry: entry(), schema: blockSchema() })) }), cloud: "allow" },
    // one block at a time, as panels built before blocks:register-set ask; goes at the next protocol version
    "blocks:register": { params: object({ panelId: panelId(), entry: entry(), schema: blockSchema() }), cloud: "allow" },
    "blocks:unregister": { params: object({ panelId: panelId(), entry: entry() }), cloud: "allow" },
    "blocks:project-define": {
        params: object({ panelId: panelId(), project: text(64), name: text(128), icon: opt(text(128)), image: opt(text(MAX_PROJECT_IMAGE)) }),
        cloud: "allow",
    },
    "blocks:project-remove": { params: object({ panelId: panelId(), project: text(64) }), cloud: "allow" },
    "blocks:projects": { params: object({ panelId: panelFilter }), cloud: "allow" },
    "blocks:list": { params: object({ panelId: panelFilter }), cloud: "allow" },
    // TODO(remove after v0.7): a v0.5 Blocks panel still asks for templates in New project
    "blocks:templates": { params: object({ panelId: panelFilter }), cloud: "allow" },
    // a block has no deadline: it is answered when its service answers, or refused when that service goes.
    // A callId, the caller's own, lets it cancel the call (blocks:cancel); with progress, how far it is
    // comes to the caller as "blocks:progress" events naming that callId
    "blocks:call": {
        params: object({ panelId: panelId(), entry: entry(), request: shape.optional(shape.json()), callId: opt(text(128)), progress: opt(shape.boolean()) }),
        cloud: "allow",
    },
    // the caller stopped waiting for a call it made on this connection: the daemon drops it and tells its block
    "blocks:cancel": { params: object({ callId: text(128) }), cloud: "allow" },
    "blocks:emit": { params: object({ panelId: panelId(), entry: entry(), payload: shape.optional(shape.json()) }), cloud: "allow" },
    // one MCP (JSON-RPC) message to the Blocks MCP; a connection's requests are its own to cancel, and stop when it closes
    "mcp:message": { params: object({ message: shape.json() }), host: true, cloud: "deny" },
    // which of the panel's events a flow listens for now: "blocks:listened:<panel>" says when that changes
    "blocks:listened": { params: object({ panelId: panelId() }), cloud: "allow" },
    // a block's files its caller is done with: each computer's daemon deletes those it keeps now, instead of when they
    // expire. One computer asks another for a panel there, `as`, which only a host credential names
    "blocks:file-release": { params: object({ files: list(object({ ref: text(32), computer: text(128) })), as: opt(panelId()) }), cloud: "allow" },
    // another computer's daemon takes a file a block gave here to the block it's handed to there, for the panel that
    // was given it: the answer says what it is, and the file comes over HTTP (blockFiles.ts in the daemon)
    "blocks:file-lend": { params: object({ ref: text(32), panelId: shape.nullable(panelId()) }), host: true, cloud: "deny" },
    // a secret a block gives: this daemon keeps its text and answers with a BlockSecret, which only the panels a
    // call hands it to may read (blockSecrets.ts in the daemon)
    "blocks:secret-keep": { params: object({ value: anyText() }), cloud: "allow" },
    "blocks:secret-read": { params: object({ secret: object({ secret: text(32), computer: text(128) }) }), cloud: "allow" },
    // as blocks:file-release, for secrets
    "blocks:secret-release": { params: object({ secrets: list(object({ secret: text(32), computer: text(128) })), as: opt(panelId()) }), cloud: "allow" },
    // as blocks:file-lend: another computer's daemon takes a secret kept here to the panel it's handed to there
    "blocks:secret-lend": { params: object({ secret: text(32), panelId: shape.nullable(panelId()) }), host: true, cloud: "deny" },
} as const satisfies Record<string, RpcDefinition>;

type Ack = { success?: boolean };
type Success = { success: boolean };

export interface RpcResults {
    "auth:pair-begin": { response: string; waitSeconds: number };
    "auth:pair": { success: boolean; token: string } & RpcSystemFacts;
    "auth:verify": { success: boolean; hostname?: string; os?: string; arch?: string } & RpcOsFacts & RpcNetworkFacts;
    "auth:scope": Ack;
    "auth:cloud": Ack;
    /** computerId: what every paired computer knows this one by */
    "auth:panel-token": { token: string; computerId?: string };
    "auth:revoke-self": { revoked: boolean };
    "events:subscribe": { success?: boolean; count?: number };

    "term:create": Ack;
    "term:write": Ack;
    "term:resize": Ack;
    "term:attach": Success;
    "term:shells": { shells: TerminalShell[] };
    "term:exists": { running: boolean };
    "term:destroy": Ack;

    "process:run": Ack;
    "process:write": Ack;
    "process:close-input": Ack;
    "process:kill": Ack;
    "process:exists": { running: boolean };
    "process:attach": Success;

    "file:getPath": { path: string };
    "file:exists": { exists: boolean };
    "file:write": { path: string };
    "file:read": { content: string | null };
    "file:delete": Success;
    "file:list": { entries: ListedFileEntry[] };
    "file:createFolder": { path: string };
    "file:move": { path: string };
    "file:clear": Success;
    "file:download": { path: string };

    "package:isInstalled": { installed: boolean };
    "package:getIndex": { index: Record<string, InstalledPackageRecord | string> };
    "package:getPath": { path: string };
    "package:download": { path: string; waiting?: PendingPackageUpdate };
    "package:release": Success;
    "package:pending": { updates: PendingPackageUpdate[] };

    "panel:list": { panels: PanelManifest[]; invalid?: InvalidPanel[]; missing?: InvalidPanel[] };
    "service:count": { running: number };
    "panel:install": { panel?: PanelManifest; held?: { processes: string[] } };
    "update:inUse": { panels: PanelManifest[]; failures: Record<string, string> };
    "panel:uninstall": { success: boolean; packagesWarning?: string };
    "panel:setEnabled": { held?: string[] };
    "panel:restartService": { restarted: boolean };
    "config:get": { data: unknown };
    "config:set": Success;
    "endpoints:get": { url: string };
    "endpoints:list": { owners: EndpointOwner[] };
    "endpoints:set": { url: string };

    "system:ip": { ip: string };
    "system:info": { service?: string; version?: string; ip?: string; username?: string } & RpcSystemFacts;
    "system:gpus": { gpus: GpuInfo[]; errors: string[] };
    "system:usage": UsageReport;
    "system:pairing-start": { code: string };
    "system:pairing-status": RpcPairingStatus;
    "system:pairing-cancel": { cancelled: boolean };
    "system:close-all": { services: number; workloads: number };
    "system:language": Ack;
    "devices:list": { devices: Device[] };
    "devices:eject": Ack;
    "shared:list": { values: SharedValues };
    "shared:set": Success;
    /** each arrangement as it was last saved on any of them, null where none was; `computerId` is this computer's */
    "home:get": { layouts: Record<HomeLayoutName, unknown>; computerId: string };
    "home:set": Success;
    "computers:list": { computers: { id: string; name: string; icon: PaperSymbol; isThis: boolean; online: boolean }[] };
    "peer:list": { icon: PaperSymbol; customIcon?: PaperSymbol; peers: PeerRecord[]; over: string[]; open: boolean };
    "peer:invite": { lines: SharedLine[]; cert: string; id: string };
    "peer:code-show": { code: string; name: string; address: string; until: number };
    "peer:code-status": { waiting: boolean; paired: string | null };
    "peer:code-hide": Success;
    "peer:keep": { id: string };
    "peer:abandon": Success;
    "peer:set-icon": Success;
    "peer:rename": Success;
    // unheard: the names of the computers that stay and weren't told in time, which still let it in until they hear
    "peer:remove": { unheard: string[] };
    "peer:moved": Success;
    "peer:group": { computers: { id: string; name: string; icon: PaperSymbol }[] };
    "peer:join": { lines: SharedLine[]; fresh?: boolean };
    "peer:sync": { lines: SharedLine[] };
    "peer:panels": { differ: string[] };
    "peer:panel": { list: PanelList };
    "peer:call-back": { reachable: boolean; error?: string };
    // current: already at that version. restarting: in place, and the
    // daemon stops for its service manager to start it. awaiting-restart:
    // in place, and it runs from the daemon's next start.
    "system:update": { status: "current" | "restarting" | "awaiting-restart" };

    "secrets:set": Success;
    "secrets:get": { found: boolean; value?: string | null };
    "secrets:delete": { deleted: boolean };
    "secrets:list": { keys: string[] };
    "secrets:purge": { purged: number };

    "backup:locations": { locations: BackupLocation[] };
    "backup:locations-problem": { problem?: string | null };
    "backup:locations-recover": { keptAs: string };
    "backup:location-usage": BackupLocationUsage;
    "backup:location-add": BackupLocation;
    "backup:location-reconnect": BackupLocation;
    "backup:location-remove": Ack;
    "backup:locations-found": { drives: FoundDrive[] };
    "backup:location-use-here": BackupLocation;
    "backup:panel-location-set": BackupStatusAnswer;
    "backup:status": BackupStatusAnswer;
    "backup:progress": { progress: BackupProgress[] };
    "backup:create": BackupRecord;
    "backup:list": { backups: BackupRecord[] };
    "backup:everywhere": { locations: BackupsAtLocation[] };
    "backup:contents": BackupFolder;
    "backup:copy": { made: string[] };
    "backup:location-secrets": { rev: string; secrets: Record<string, string> };
    "backup:stored": { files: { name: string; size: number }[]; available: number | null };
    "backup:stored-folder": Success;
    "backup:stored-remove": Success;
    "backup:restore": BackupRecord;
    "backup:delete": Ack;

    "ports:claim": PortClaim;
    /** TODO(remove after v0.6): a v0.5 panel calls it after its claim on every start */
    "ports:prepare": PortClaim;
    "ports:release": Ack;
    "ports:check": { problem: string | null };
    "ports:list": { claims: PortClaim[] };
    "ports:all": { claims: PortClaim[]; policy: PortPolicy };
    "ports:policy-set": { policy: PortPolicy };

    "problems:report": Ack;
    "problems:clear": Ack;
    "problems:clear-prefix": Ack;
    "problems:list": { problems: PanelProblem[] };
    "problems:every": { panels: Record<string, PanelProblem[]> };

    "pages:open": Ack;

    "blocks:register-set": Ack;
    "blocks:register": Ack;
    "blocks:unregister": Ack;
    "blocks:project-define": Ack;
    "blocks:project-remove": Ack;
    "blocks:projects": { projects: BlockProjectInfo[] };
    "blocks:list": { entries: BlockInfo[] };
    /** TODO(remove after v0.7): a v0.5 Blocks panel still asks for templates in New project */
    "blocks:templates": { templates: never[] };
    "blocks:call": { result: unknown };
    "blocks:cancel": { cancelled: boolean };
    // null for a notification, and for a request the client cancelled: neither is answered
    "mcp:message": { answer: Record<string, unknown> | null };
    "blocks:emit": Ack;
    "blocks:listened": { entries: string[] };
    "blocks:file-release": { released: number };
    "blocks:file-lend": { name: string; type: string; size: number };
    "blocks:secret-keep": { secret: string; computer: string };
    "blocks:secret-read": { value: string };
    "blocks:secret-release": { released: number };
    "blocks:secret-lend": { value: string };
}

export type RpcAction = keyof typeof RPC;
/** An action's params, as its handler is given them and its caller sends them. */
export type RpcParams<A extends RpcAction> = (typeof RPC)[A]["params"] extends ObjectShape<infer F> ? ObjectOf<F> : never;
/** What an action answers. */
export type RpcResult<A extends RpcAction> = RpcResults[A];

export function isRpcAction(action: unknown): action is RpcAction {
    return typeof action === "string" && Object.hasOwn(RPC, action);
}

/** An action someone signed in through Paperboard Cloud may call; false for any other, and for no action at all. */
export function cloudAllows(action: unknown): action is RpcAction {
    return isRpcAction(action) && RPC[action].cloud === "allow";
}

/**
 * A call's params as its handler is given them, or an InvalidParamsError
 * naming the action and the field. Params that aren't an object read as
 * none: an action that needs one is refused for the field it misses.
 */
export function readParams<A extends RpcAction>(action: A, params: unknown): RpcParams<A> {
    const given = typeof params === "object" && params !== null && !Array.isArray(params) ? params : {};
    try {
        const definition: RpcDefinition = RPC[action];
        return readValue(definition.params, given, "") as RpcParams<A>;
    } catch (err) {
        if (err instanceof InvalidParamsError) throw new InvalidParamsError(`${err.message} (in ${action})`);
        throw err;
    }
}
