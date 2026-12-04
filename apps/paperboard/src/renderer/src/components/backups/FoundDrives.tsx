import { type Component, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { PaperButton, PaperError, PaperList, PaperListItem, PaperSectionHeader, createAction, createRead } from "@mileniumhq/paperui";
import { backupLocationsApi, devicesApi, type FoundDrive } from "@mileniumhq/paperapi";
import { LocationLogo } from "./providers";

/** a computer that can be asked, as the page knows it */
export interface AskedComputer {
    id: string;
    name: string;
    isLocal?: boolean;
}

type Found = FoundDrive & { key: string; computer: AskedComputer };

// The storage devices plugged into the connected computers that hold backups
// none of them uses: a lost computer's drive, or one from before a fresh
// start. Adding one makes it that computer's location, its backups with it.
// Nothing shows while there are none.
const FoundDrives: Component<{ computers: readonly AskedComputer[]; locationsOf: string; onAdded: () => void }> = (props) => {
    // asked again when a computer joins or leaves, not when one's status line changes
    const ids = createMemo(() => props.computers.map((computer) => computer.id).join("\n"));
    const read = createRead(
        async () => {
            const computers = untrack(() => props.computers);
            const each = await Promise.all(
                computers.map(async (computer) => (await backupLocationsApi.found(computer.id)).map((drive): Found => ({ ...drive, key: `${computer.id}/${drive.deviceId}`, computer }))),
            );
            return each.flat();
        },
        {
            source: () => ids() || false,
            key: "key",
            changed: (reload) => {
                const offDevices = devicesApi.onChanged(reload);
                const offLocations = backupLocationsApi.onChanged(reload, props.locationsOf);
                return () => {
                    offDevices();
                    offLocations();
                };
            },
        },
    );
    const using = createAction();
    const [adding, setAdding] = createSignal<string | null>(null);

    const add = async (drive: Found) => {
        setAdding(drive.key);
        await using.run(`Couldn't add ${drive.name}`, async () => {
            if (drive.location) await backupLocationsApi.useHere(drive.location.id, drive.computer.id);
            else await backupLocationsApi.add({ kind: "device", label: drive.name, deviceId: drive.deviceId }, drive.computer.id);
            props.onAdded();
            await read.reload();
        });
        setAdding(null);
    };

    const where = (drive: Found) => (drive.computer.isLocal ? "this computer" : drive.computer.name);
    const description = (drive: Found) => (drive.location ? `${drive.location.detail}, plugged into ${where(drive)}` : `Holds Paperboard backups, plugged into ${where(drive)}`);

    return (
        <>
            <Show when={read.error()}>
                {(err) => <PaperError title="Couldn't look for storage devices with backups" error={err()} action={{ label: "Try again", disabled: read.loading(), onClick: () => void read.reload() }} />}
            </Show>
            <Show when={(read.value()?.length ?? 0) > 0}>
                <PaperSectionHeader title="Storage Devices With Backups" />
                <PaperList selectable={false} standalone>
                    <For each={read.value()}>
                        {(drive) => (
                            <PaperListItem
                                value={drive.key}
                                icon={<LocationLogo kind="device" />}
                                description={description(drive)}
                                actions={
                                    <PaperButton size="small" variant="primary" busy={adding() === drive.key} onClick={() => void add(drive)}>
                                        {drive.location ? (drive.computer.isLocal ? "Use Here" : `Use on ${drive.computer.name}`) : "Add"}
                                    </PaperButton>
                                }
                            >
                                {drive.location?.label ?? drive.name}
                            </PaperListItem>
                        )}
                    </For>
                </PaperList>
            </Show>
        </>
    );
};

export default FoundDrives;
