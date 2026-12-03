import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function DevicesApiDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Devices API</PaperText>
            <PaperText preset="body" as="p">
                The devices plugged into every paired computer, as one list: USB drives, SD cards and second disks for now.
                Each device says which computer it's in, and is asked of, and ejected on, that computer.
                It says what's there; what a device is for belongs to the panel.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperCode block language="tsx">
{`import { devicesApi, onComputer } from "@mileniumhq/paperapi";

// every computer's devices
const { devices, unreachable } = await devicesApi.list();
for (const device of devices) show(device.name, device.computer, device.space?.free);
for (const computer of unreachable) note(\`\${computer.name}: \${computer.error}\`);

// list again when one is plugged in or pulled out anywhere
const stop = devicesApi.onChanged(() => void refresh());

// let one go, on the computer it's in
await devicesApi.eject(devices[0]);

// one computer's
const there = await onComputer(computerId).devices.list();`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="api">API</PaperText>
            <PaperCode block language="tsx">
{`devicesApi.list(): Promise<DeviceList>;
devicesApi.eject(device: { computer: string; id: string }): Promise<void>;
devicesApi.onChanged(listener: () => void): () => void;

// one computer's: onComputer(id).devices, or createDeviceApi() in a service for its own
interface DeviceApi {
    list(): Promise<Device[]>;
    eject(id: string): Promise<void>;
    onChanged(listener: () => void): () => void;
}

interface Device {
    /** the computer it's in, by the id onComputer takes */
    computer: string;
    /** its id on that computer, from its volume's UUID or serial */
    id: string;
    kind: "storage";
    /** its label; "Samsung T7 (E:)" on Windows */
    name: string;
    /** where its files are, as a whole path on its computer */
    mount: string;
    /** bytes in all and free; null when its computer can't read them */
    space: { total: number; free: number } | null;
}

interface DeviceList {
    /** this computer's first, then each paired computer's */
    devices: Device[];
    /** the computers that couldn't be asked (one that's off), and why */
    unreachable: { computer: string; name: string; error: string }[];
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>A device is known by its computer and its id, as any row from several computers is. See <PaperLink href="/docs/paperapi/computers/">Computers</PaperLink>.</li>
                <li>Its id comes from the volume (its filesystem UUID, or its serial on Windows), so it stays the same wherever the device is mounted, and another stick in the same drive letter is another device. A volume without one is known by where it's mounted.</li>
                <li>Its <PaperCode>mount</PaperCode> is a folder on its computer: a service there reads and writes it as any other, and Backups and Drive take it as one.</li>
                <li>Storage is a disk mounted for its files: under <PaperCode>/media</PaperCode>, <PaperCode>/run/media</PaperCode> or <PaperCode>/mnt</PaperCode> on Linux, in <PaperCode>/Volumes</PaperCode> on a Mac, and a drive letter on Windows. Never the disk the system runs from, a network share or a filesystem the system mounts for itself.</li>
                <li>A Linux computer without a desktop lists only what someone mounted there.</li>
                <li>Each computer looks every 2 seconds. <PaperCode>onChanged</PaperCode> hears a device plugged in, pulled out or renamed, a computer paired or removed, and a connection coming back. A change in the space on one says nothing: read it with <PaperCode>list</PaperCode>.</li>
                <li><PaperCode>eject</PaperCode> asks the system to let it go (udisks, diskutil, the Windows shell), and rejects with why when it can't, such as a file still open on it. While Paperboard makes or restores a backup on it, eject is refused and says so.</li>
                <li>Nothing on a device is ever run.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
