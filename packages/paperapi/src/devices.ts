// The devices plugged into the paired computers, as one list: storage for
// now (USB drives, SD cards, a second disk). Each device says which computer
// it's in, and is asked of, and ejected on, that computer. A device's mount
// is a whole path on its computer, the way a panel's service, backups and
// Drive name a folder there. The API says what's there; what a device is
// for belongs to panels.
import { computersApi, onComputer, type Computer } from "./computers";
import { DEVICES_EVENT } from "./channels";
import { debugErr } from "./debug";
import { errorMessage } from "./errors";
import { RPC_ROUTES } from "./ipc";
import { whenChanged } from "./transport/whenChanged";

/** A device plugged into one of the paired computers. */
export interface Device {
    /** the computer it's in, by the id onComputer takes */
    computer: string;
    /** its id on that computer, from its volume's UUID or serial: the same wherever it's mounted, and another stick in the same slot is another device */
    id: string;
    /** "storage": a disk with files on it */
    kind: "storage";
    /** what people call it: its label, "Samsung T7 (E:)" on Windows */
    name: string;
    /** where its files are, as a whole path on its computer: "/run/media/pxl/Samsung T7", "E:\\" */
    mount: string;
    /** bytes in all and free on it; null when its computer can't read them */
    space: { total: number; free: number } | null;
}

/** A computer whose devices couldn't be listed. */
export interface DevicesUnreachable {
    computer: string;
    name: string;
    /** why it couldn't be asked */
    error: string;
}

/** Every computer's devices, as one list. */
export interface DeviceList {
    /** this computer's first, then each paired computer's, in the order computersApi lists them */
    devices: Device[];
    /** the computers that couldn't be asked (one that's off), and why */
    unreachable: DevicesUnreachable[];
}

/** One computer's devices: onComputer(id).devices; the one a service runs on when none is named. */
export const createDeviceApi = (computer?: string) => ({
    /** the devices plugged in now, with the space on each */
    list: (): Promise<Device[]> => RPC_ROUTES["devices-list"].call(computer, {}),

    /** lets a device go so it can be pulled out; refused while something still uses its files, or a backup is made on it */
    eject: (id: string): Promise<void> => RPC_ROUTES["devices-eject"].call(computer, { id }),

    /** hears that a device was plugged in, pulled out or renamed, and that the connection came back, when one may have */
    onChanged: (listener: () => void): (() => void) => whenChanged(DEVICES_EVENT, listener, computer),
});

const on = (computer: string) => onComputer(computer).devices;

/** The devices of every paired computer. */
export const devicesApi = {
    /** every device of every computer that answers; one that doesn't is named, with why */
    list: async (): Promise<DeviceList> => {
        const computers = await computersApi.list();
        const answers = await Promise.allSettled(computers.map(({ id }) => on(id).list()));
        const list: DeviceList = { devices: [], unreachable: [] };
        answers.forEach((answer, i) => {
            const { id, name } = computers[i];
            if (answer.status === "fulfilled") list.devices.push(...answer.value);
            else list.unreachable.push({ computer: id, name, error: errorMessage(answer.reason) });
        });
        return list;
    },

    /** lets a device go, on the computer it's in */
    eject: (device: Pick<Device, "computer" | "id">): Promise<void> => on(device.computer).eject(device.id),

    /**
     * Hears that a device was plugged into, or pulled out of, any computer,
     * that a computer was paired or removed, and that a connection came
     * back: list again when it does.
     */
    onChanged: (listener: () => void): (() => void) => {
        const following = new Map<string, () => void>();
        let stopped = false;
        let asked = 0;
        const follow = async (told: boolean) => {
            const mine = ++asked;
            let computers: Computer[];
            try {
                computers = await computersApi.list();
            } catch (err) {
                // quiet: the connection coming back says the computers may have changed, and this follows them again
                debugErr("the paired computers, for their devices", err);
                return;
            }
            // a later look at the computers is the one that counts
            if (stopped || mine !== asked) return;
            const ids = new Set(computers.map(({ id }) => id));
            for (const [id, off] of following) {
                if (ids.has(id)) continue;
                off();
                following.delete(id);
            }
            for (const { id } of computers) if (!following.has(id)) following.set(id, on(id).onChanged(listener));
            if (told) listener();
        };
        const offComputers = computersApi.onChanged(() => void follow(true));
        void follow(false);
        return () => {
            stopped = true;
            offComputers();
            for (const off of following.values()) off();
            following.clear();
        };
    },
};

export const devices = devicesApi;
