import { type Component, For, Show } from "solid-js";
import { PaperError, PaperFlex, PaperSelector, PaperSelectorItem, PaperText, createRead, formatBytes } from "@mileniumhq/paperui";
import { computersApi, devicesApi, type Device } from "@mileniumhq/paperapi";
import { t } from "../../../../shared/lang";

/** a device as the picker lists it: a device's id is its computer's own, so the two make its key */
export type PickedDevice = Device & { key: string; computerName: string };

// The storage devices plugged into every computer, to back up to one. It
// follows them being plugged in and pulled out, and names the computers that
// couldn't be asked.
const DevicePicker: Component<{ selected: string | null; disabled: boolean; onPick: (device: PickedDevice) => void }> = (props) => {
    const read = createRead(
        async () => {
            const [{ devices, unreachable }, computers] = await Promise.all([devicesApi.list(), computersApi.list()]);
            const nameOf = (id: string) => computers.find((computer) => computer.id === id)?.name ?? t("devicePicker.anotherComputer");
            return {
                devices: devices.map((device): PickedDevice => ({ ...device, key: `${device.computer}/${device.id}`, computerName: nameOf(device.computer) })),
                unreachable,
            };
        },
        { key: "key", changed: (reload) => devicesApi.onChanged(reload) },
    );

    const where = (device: PickedDevice) => (device.space ? t("devicePicker.where", { computer: device.computerName, free: formatBytes(device.space.free), total: formatBytes(device.space.total) }) : device.computerName);

    return (
        <PaperFlex direction="column" gap="half">
            <Show when={read.error()}>
                {(err) => <PaperError title={t("devicePicker.listFailed")} error={err()} action={{ label: t("common.tryAgain"), disabled: read.loading(), onClick: () => void read.reload() }} />}
            </Show>
            <Show when={read.value()} fallback={<Show when={!read.error()}><PaperText preset="hint">{t("devicePicker.looking")}</PaperText></Show>}>
                {(found) => (
                    <>
                        <Show
                            when={found().devices.length > 0}
                            fallback={<PaperText preset="hint">{t("devicePicker.none")}</PaperText>}
                        >
                            <PaperSelector
                                name="backup-device"
                                value={props.selected ?? ""}
                                onValueChange={(key) => {
                                    const device = found().devices.find((d) => d.key === key);
                                    if (device) props.onPick(device);
                                }}
                            >
                                <For each={found().devices}>
                                    {(device) => (
                                        <PaperSelectorItem value={device.key} icon="hard_drive" disabled={props.disabled} description={where(device)}>
                                            {device.name}
                                        </PaperSelectorItem>
                                    )}
                                </For>
                            </PaperSelector>
                        </Show>
                        <For each={found().unreachable}>
                            {(computer) => <PaperText preset="hint">{t("devicePicker.unreachable", { name: computer.name })}</PaperText>}
                        </For>
                    </>
                )}
            </Show>
        </PaperFlex>
    );
};

export default DevicePicker;
