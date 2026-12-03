// The kinds of backup location that can be added. Each provider names its
// form and how to connect it; the add-location window lists them in order,
// so a new kind is one more entry here.
import { Match, Switch, type JSX } from "solid-js";
import { PaperIcon } from "@mileniumhq/paperui";
import styles from "./providers.module.css";
import { backupLocationsApi, type BackupLocation } from "@mileniumhq/paperapi";
import { shellIpc } from "../../lib/shell";
import { CLOUD_NAMES, isCloudKind, type CloudKind } from "../../../../shared/cloudLocations";
import dropboxLogo from "../../assets/providers/dropbox.svg";
import googleDriveLogo from "../../assets/providers/google-drive.svg";
import oneDriveLogo from "../../assets/providers/onedrive.svg";

export interface ProviderField {
    key: string;
    label: string;
    secret?: boolean;
}

export interface ProviderToggle {
    key: string;
    label: string;
    description: string;
}

export interface BackupProvider {
    kind: Exclude<BackupLocation["kind"], "local" | "computer">;
    name: string;
    description?: string;
    /** a short paragraph shown above the form */
    intro?: string;
    /** the location's name when the provider has no Name field */
    defaultLabel?: string;
    fields: readonly ProviderField[];
    toggles?: readonly ProviderToggle[];
    /** a storage device is picked from those plugged in (DevicePicker), which fills in computer, deviceId and label */
    picksDevice?: boolean;
    /** connecting signs in through a browser on this machine, which browser mode cannot host */
    needsDesktopApp?: boolean;
    submitLabel: string;
    busyLabel: string;
    connect: (values: Record<string, string>, toggles: Record<string, boolean>, computerId: string) => Promise<unknown>;
    /** stops a connect that waits on the person (a browser sign-in); its connect then rejects */
    cancel?: () => Promise<unknown>;
}

function S3Logo(): JSX.Element {
    // a bucket: the S3 kind covers AWS, R2, B2 and MinIO, so no one brand's mark
    return (
        <svg viewBox="0 0 24 24" aria-hidden="true" class={styles.mark}>
            <ellipse cx="12" cy="6" rx="8" ry="2.6" fill="none" stroke="currentColor" stroke-width="1.8" />
            <path d="M4 6l1.9 12.6c.3 1.9 2.9 3 6.1 3s5.8-1.1 6.1-3L20 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
            <path d="M5.2 11.2c1.5 1 3.9 1.6 6.8 1.6s5.3-.6 6.8-1.6" fill="none" stroke="currentColor" stroke-width="1.4" opacity="0.55" />
        </svg>
    );
}

const CLOUD_LOGOS: Record<CloudKind, string> = { gdrive: googleDriveLogo, onedrive: oneDriveLogo, dropbox: dropboxLogo };

/** A location's logo, sized to the icon slot it sits in. */
export function LocationLogo(props: { kind: BackupLocation["kind"]; icon?: BackupLocation["icon"]; size?: "small" | "medium" }): JSX.Element {
    const size = () => styles[props.size ?? "medium"];
    const cloud = () => (isCloudKind(props.kind) ? props.kind : null);
    return (
        <Switch fallback={<PaperIcon class={`${styles.symbol} ${size()}`}>{props.icon ?? (props.kind === "device" ? "hard_drive" : "computer")}</PaperIcon>}>
            <Match when={cloud()}>{(kind) => <img src={CLOUD_LOGOS[kind()]} alt="" class={`${styles.logo} ${size()}`} />}</Match>
            <Match when={props.kind === "s3"}>
                <span class={`${styles.logo} ${size()}`}><S3Logo /></span>
            </Match>
        </Switch>
    );
}

function cloudProvider(kind: CloudKind, account: string, intro: string): BackupProvider {
    return {
        kind,
        name: CLOUD_NAMES[kind],
        description: `Save backups to your ${account} account`,
        intro,
        defaultLabel: CLOUD_NAMES[kind],
        fields: [],
        needsDesktopApp: true,
        submitLabel: `Sign In With ${account}`,
        busyLabel: `Waiting for ${account}...`,
        connect: (v, _t, computerId) => shellIpc().invoke("backup-cloud-connect", { kind, computerId, label: v.label ?? "" }),
        cancel: () => shellIpc().invoke("backup-cloud-cancel"),
    };
}

// OneDrive can't be added yet: Paperboard has no Microsoft client to sign in with, so it isn't listed
export const BACKUP_PROVIDERS: readonly BackupProvider[] = [
    cloudProvider("gdrive", "Google", 'Paperboard keeps backups in a "Paperboard Backups" folder in your Drive and can\'t see your other files.'),
    cloudProvider("dropbox", "Dropbox", 'Paperboard keeps backups in a "Paperboard Backups" folder under Apps in your Dropbox and can\'t see your other files.'),
    {
        kind: "device",
        name: "Storage device",
        description: "Save backups to a USB drive or SD card",
        intro: "Backups go in a hidden .paperboard-ext folder on it, from the computer it's plugged into. They aren't encrypted: anyone with the drive can read them.",
        fields: [],
        picksDevice: true,
        submitLabel: "Add Device",
        busyLabel: "Adding...",
        connect: (v) => backupLocationsApi.add({ kind: "device", label: v.label ?? "", deviceId: v.deviceId ?? "" }, v.computer),
    },
    {
        kind: "s3",
        name: "S3 bucket",
        description: "Save backups to Amazon S3, R2, B2 or your own MinIO",
        fields: [
            { key: "label", label: "Name" },
            { key: "endpoint", label: "Server address" },
            { key: "region", label: "Region" },
            { key: "bucket", label: "Bucket name" },
            { key: "prefix", label: "Folder (optional)" },
            { key: "accessKeyId", label: "Access key ID" },
            { key: "secretAccessKey", label: "Secret access key", secret: true },
        ],
        toggles: [{ key: "pathStyle", label: "Self-hosted server", description: "Turn on for MinIO and other servers you run yourself" }],
        submitLabel: "Add Bucket",
        busyLabel: "Checking...",
        connect: (v, t, computerId) =>
            backupLocationsApi.add(
                { kind: "s3", label: v.label ?? "", endpoint: v.endpoint ?? "", region: v.region ?? "", bucket: v.bucket ?? "", prefix: v.prefix ?? "", accessKeyId: v.accessKeyId ?? "", secretAccessKey: v.secretAccessKey ?? "", pathStyle: Boolean(t.pathStyle) },
                computerId,
            ),
    },
];
