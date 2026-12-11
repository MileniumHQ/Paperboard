import { type Component, createMemo, For, Show, untrack } from "solid-js";
import { PaperButton, PaperFlex, PaperList, PaperListItem, PaperSectionHeader, PaperText, createAction, createRead } from "@mileniumhq/paperui";
import { backupLocationsApi, devicesApi, errorMessage, type FoundDrive } from "@mileniumhq/paperapi";
import { deviceLocationLabel } from "./locationLabel";
import { LocationLogo } from "./providers";
import { t } from "../../../../shared/lang";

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
// A computer that couldn't be asked is named; the others' drives still show.
// Nothing shows while there's nothing to say.
const FoundDrives: Component<{ computers: readonly AskedComputer[]; locationsOf: string; takenLabels: readonly string[]; onAdded: () => void }> = (props) => {
    // asked again when a computer joins or leaves, not when one's status line changes
    const ids = createMemo(() => props.computers.map((computer) => computer.id).join("\n"));
    const read = createRead(
        async () => {
            const computers = untrack(() => props.computers);
            const answers = await Promise.allSettled(computers.map((computer) => backupLocationsApi.found(computer.id)));
            const found: { drives: Found[]; unreachable: { key: string; name: string; error: string }[] } = { drives: [], unreachable: [] };
            answers.forEach((answer, i) => {
                const computer = computers[i]!;
                if (answer.status === "fulfilled") found.drives.push(...answer.value.map((drive): Found => ({ ...drive, key: `${computer.id}/${drive.deviceId}`, computer })));
                else found.unreachable.push({ key: computer.id, name: computer.name, error: errorMessage(answer.reason) });
            });
            return found;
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

    return (
        <Show when={read.value()}>
            {(found) => (
                <Show when={found().drives.length > 0 || found().unreachable.length > 0}>
                    <PaperFlex direction="column" gap="half" fullWidth>
                        <PaperSectionHeader title={t("foundDrives.title")} />
                        <Show when={found().drives.length > 0}>
                            <PaperList selectable={false} standalone>
                                <For each={found().drives}>
                                    {(drive) => <FoundDriveRow drive={drive} takenLabels={props.takenLabels} onAdded={() => {
                                        props.onAdded();
                                        return read.reload();
                                    }} />}
                                </For>
                            </PaperList>
                        </Show>
                        <For each={found().unreachable}>
                            {(computer) => <PaperText preset="hint" inset>{t("foundDrives.lookFailed", { name: computer.name, reason: computer.error })}</PaperText>}
                        </For>
                    </PaperFlex>
                </Show>
            )}
        </Show>
    );
};

/** One found drive, with its own action: Add, or Use Here for another computer's. */
const FoundDriveRow: Component<{ drive: Found; takenLabels: readonly string[]; onAdded: () => Promise<void> }> = (props) => {
    const using = createAction();
    const where = () => (props.drive.computer.isLocal ? t("panels.thisComputer") : props.drive.computer.name);
    const verb = () => (props.drive.location ? (props.drive.computer.isLocal ? t("foundDrives.useHere") : t("foundDrives.useOn", { name: props.drive.computer.name })) : t("library.add"));
    const add = () => {
        const drive = props.drive;
        const location = drive.location;
        return using.run(location ? t("foundDrives.useFailed", { name: location.label, computer: where() }) : t("library.addFailed", { name: drive.name }), async () => {
            if (location) await backupLocationsApi.useHere(location.id, drive.computer.id);
            else await backupLocationsApi.add({ kind: "device", label: deviceLocationLabel(drive.name, props.takenLabels), deviceId: drive.deviceId }, drive.computer.id);
            // busy until the list no longer offers it
            await props.onAdded();
        });
    };
    return (
        <PaperListItem
            value={props.drive.key}
            icon={<LocationLogo kind="device" />}
            description={props.drive.location ? t("foundDrives.detailPlugged", { detail: props.drive.location.detail, computer: where() }) : t("foundDrives.plugged", { computer: where() })}
            actions={
                <PaperButton size="small" variant="primary" busy={using.busy()} onClick={() => void add()}>
                    {verb()}
                </PaperButton>
            }
        >
            {props.drive.location?.label ?? props.drive.name}
        </PaperListItem>
    );
};

export default FoundDrives;
