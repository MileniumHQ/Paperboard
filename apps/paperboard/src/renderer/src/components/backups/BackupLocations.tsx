import { type Component, createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { PaperButton, PaperEmptyState, PaperError, PaperFlex, PaperIcon, PaperList, PaperListItem, PaperModal, PaperPage, PaperSectionHeader, PaperText, createAction, createLatest, createRead, showToast } from "@mileniumhq/paperui";
import { backupLocationsApi, type BackupLocation } from "@mileniumhq/paperapi";
import { isBrowserShell, shellIpc, type ComputerInfo } from "../../lib/shell";
import { CLOUD_NAMES, isCloudKind, type CloudKind } from "../../../../shared/cloudLocations";
import { needsPairing } from "../computer/ComputerState";
import { createLocationUsage, usageText } from "./locationUsage";
import { LocationLogo } from "./providers";
import AddLocationModal from "./AddLocationModal";
import FoundDrives, { type AskedComputer } from "./FoundDrives";

// Settings' Backups page: the locations panels can keep backups in, what each
// holds and has free, adding one, and removing one. Every paired computer has
// the same ones, so whichever is connected is asked, this one first. Removing
// a location keeps the backups already there.
const BackupLocations: Component<{ computers: readonly ComputerInfo[]; compact?: boolean; shown: boolean }> = (props) => {
    const connected = createMemo(() => props.computers.filter((computer) => computer.status.connected && !needsPairing(computer)));
    const asked = createMemo(() => (connected().find((computer) => computer.isLocal) ?? connected()[0]) as ComputerInfo | undefined);
    return (
        <PaperPage padding={props.compact ? "full" : undefined}>
            <Show
                when={asked()?.id}
                keyed
                fallback={<PaperEmptyState icon="cloud_off" title="No computer can be reached" description="Backup locations show here once one of your computers is connected." />}
            >
                {(id) => <Locations computerId={id} computers={connected()} shown={props.shown} />}
            </Show>
        </PaperPage>
    );
};

const Locations: Component<{ computerId: string; computers: readonly AskedComputer[]; shown: boolean }> = (props) => {
    // reconciled by id: a reload keeps each row, and its space line, as it is.
    // A damaged locations file is no list: it is shown with its own recovery action.
    const read = createRead(
        async (): Promise<{ problem: string } | { locations: BackupLocation[] }> => {
            const damaged = await backupLocationsApi.problem(props.computerId);
            return damaged ? { problem: damaged } : { locations: await backupLocationsApi.list(props.computerId) };
        },
        { changed: (reload) => backupLocationsApi.onChanged(reload, props.computerId) },
    );
    // a read that failed keeps the locations it last showed, under the failure
    const locations = () => {
        const shown = read.value();
        return shown && "locations" in shown ? shown.locations : null;
    };
    const problem = () => {
        const shown = read.value();
        return shown && "problem" in shown ? shown.problem : "";
    };
    // each location's space is read again with every reload; it keeps the space it showed until its new answer is in
    const [round, setRound] = createSignal(0);
    const load = () => {
        setRound((n) => n + 1);
        return read.reload();
    };
    // the page stays mounted while hidden: what a panel backed up meanwhile is counted as it comes back into view
    createEffect(on(() => props.shown, (shown) => {
        if (shown) void load();
    }, { defer: true }));
    const recovery = createAction();
    const recovering = recovery.busy;
    const [adding, setAdding] = createSignal(false);
    const [removing, setRemoving] = createSignal<BackupLocation | null>(null);
    const removal = createAction();
    const removeBusy = removal.busy;

    // signing a cloud location in again keeps its folder and backups
    const [reconnecting, setReconnecting] = createSignal<string | null>(null);
    const reconnection = createAction();
    // a reconnect that was canceled drops its answer
    const reconnects = createLatest();
    const reconnect = async (location: BackupLocation, kind: CloudKind) => {
        // its sign-in opens a window only the app can
        if (isBrowserShell()) {
            showToast({ variant: "warning", title: `Reconnect ${location.label} from the Paperboard app`, message: `${CLOUD_NAMES[kind]}'s sign-in can't open in browser mode.` });
            return;
        }
        const current = reconnects();
        setReconnecting(location.id);
        await reconnection.run(`${location.label} couldn't be reconnected`, async () => {
            try {
                await shellIpc().invoke("backup-cloud-connect", { kind, computerId: props.computerId, locationId: location.id });
                if (current()) await load();
            } catch (err) {
                if (current()) throw err;
            }
        });
        if (current()) setReconnecting(null);
    };
    const cancelReconnect = async () => {
        reconnects.cancel();
        setReconnecting(null);
        await reconnection.run("The sign-in could not be canceled", () => shellIpc().invoke("backup-cloud-cancel"));
    };

    const recover = () =>
        recovery.run("The damaged locations file could not be set aside", async () => {
            await backupLocationsApi.recover(props.computerId);
            await load();
        });

    const remove = async () => {
        const target = removing();
        if (!target) return;
        await removal.run(`Couldn't remove ${target.label}`, async () => {
            await backupLocationsApi.remove(target.id, props.computerId);
            setRemoving(null);
            await load();
        });
    };

    return (
        <>
            <PaperSectionHeader title="Backup Locations">
                <PaperButton size="small" variant="primary" disabled={Boolean(problem())} onClick={() => setAdding(true)}>
                    <PaperIcon>add</PaperIcon>
                    Add Location
                </PaperButton>
            </PaperSectionHeader>

            <PaperFlex direction="column" gap="full" fullWidth>
                <Show when={read.error()}>
                    {(err) => (
                        <PaperError
                            title="Couldn't load backup locations"
                            error={err()}
                            action={{ label: "Try again", disabled: read.loading(), onClick: () => void load() }}
                        />
                    )}
                </Show>
                <Show when={!read.error() && problem()}>
                    {(why) => (
                        <>
                            <PaperError
                                title="The backup locations file is damaged"
                                error={why()}
                                action={{ label: recovering() ? "Setting Aside..." : "Set Aside and Start Fresh", disabled: recovering(), onClick: () => void recover() }}
                            />
                            <PaperText preset="hint" inset>
                                Starting fresh empties this list, and panels choose a location again. Backups already at your locations are not deleted.
                            </PaperText>
                        </>
                    )}
                </Show>
                <Show when={!read.value() && !read.error()}>
                    <PaperText preset="hint" inset>Loading locations…</PaperText>
                </Show>
                <Show when={locations()}>
                    {(all) => (
                        <PaperList selectable={false} standalone>
                            <For each={all()}>
                                {(location) => {
                                    const usage = createLocationUsage(location.id, props.computerId, round);
                                    return (
                                        <PaperListItem
                                            value={location.id}
                                            icon={<LocationLogo kind={location.kind} icon={location.icon} />}
                                            description={
                                                <PaperFlex direction="column">
                                                    <span>{location.detail}</span>
                                                    <span>{usageText(usage, location.kind)}</span>
                                                </PaperFlex>
                                            }
                                            actions={
                                                <>
                                                    <Show when={isCloudKind(location.kind) && location.kind}>
                                                        {(kind) => (
                                                            <PaperButton
                                                                size="tiny"
                                                                variant="text"
                                                                disabled={reconnecting() !== null}
                                                                onClick={() => void reconnect(location, kind())}
                                                            >
                                                                {reconnecting() === location.id ? `Waiting for ${CLOUD_NAMES[kind()]}...` : "Reconnect"}
                                                            </PaperButton>
                                                        )}
                                                    </Show>
                                                    <Show when={reconnecting() === location.id}>
                                                        <PaperButton size="tiny" variant="text" onClick={() => void cancelReconnect()}>Cancel</PaperButton>
                                                    </Show>
                                                    <Show when={location.removable && reconnecting() !== location.id}>
                                                        <PaperButton icon size="tiny" title="Remove" aria-label={`Remove ${location.label}`} onClick={() => setRemoving(location)}>
                                                            delete
                                                        </PaperButton>
                                                    </Show>
                                                </>
                                            }
                                        >
                                            {location.label}
                                        </PaperListItem>
                                    );
                                }}
                            </For>
                        </PaperList>
                    )}
                </Show>
                <PaperText preset="hint" inset>
                    A panel asks where to keep its backups the first time it makes one. Each of your computers is a location, and any you add here work from all of them.
                </PaperText>
                {/* their devices are followed only while the page shows */}
                <Show when={props.shown && !problem()}>
                    <FoundDrives
                        computers={props.computers}
                        locationsOf={props.computerId}
                        takenLabels={(locations() ?? []).map((location) => location.label)}
                        onAdded={() => void load()}
                    />
                </Show>
            </PaperFlex>

            <AddLocationModal
                computerId={props.computerId}
                takenLabels={(locations() ?? []).map((location) => location.label)}
                open={adding()} onClose={() => setAdding(false)} onAdded={() => void load()} />

            <PaperModal
                open={removing() !== null}
                onClose={() => !removeBusy() && setRemoving(null)}
                title="Remove Backup Location"
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" disabled={removeBusy()} onClick={() => setRemoving(null)}>Cancel</PaperButton>
                        <PaperButton variant="danger" disabled={removeBusy()} onClick={() => void remove()}>{removeBusy() ? "Removing..." : "Remove"}</PaperButton>
                    </>
                }
            >
                <PaperText preset="text">
                    Remove <strong>{removing()?.label}</strong> from all your computers? Panels using it stop making backups until you choose another location. Backups already there are not deleted.
                </PaperText>
            </PaperModal>
        </>
    );
};

export default BackupLocations;
