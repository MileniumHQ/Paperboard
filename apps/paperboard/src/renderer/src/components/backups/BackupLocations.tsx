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
import { t } from "../../../../shared/lang";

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
                fallback={<PaperEmptyState icon="cloud_off" title={t("backups.noComputer")} description={t("backups.noComputerHint")} />}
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
            showToast({ variant: "warning", title: t("backups.reconnectInApp", { name: location.label }), message: t("backups.reconnectInAppMessage", { service: CLOUD_NAMES[kind] }) });
            return;
        }
        const current = reconnects();
        setReconnecting(location.id);
        await reconnection.run(t("backups.reconnectFailed", { name: location.label }), async () => {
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
        await reconnection.run(t("addLocation.cancelFailed"), () => shellIpc().invoke("backup-cloud-cancel"));
    };

    const recover = () =>
        recovery.run(t("backups.recoverFailed"), async () => {
            await backupLocationsApi.recover(props.computerId);
            await load();
        });

    const remove = async () => {
        const target = removing();
        if (!target) return;
        await removal.run(t("backups.removeFailed", { name: target.label }), async () => {
            await backupLocationsApi.remove(target.id, props.computerId);
            setRemoving(null);
            await load();
        });
    };

    return (
        <>
            <PaperSectionHeader title={t("backups.title")}>
                <PaperButton size="small" variant="primary" disabled={Boolean(problem())} onClick={() => setAdding(true)}>
                    <PaperIcon>add</PaperIcon>
                    {t("backups.add")}
                </PaperButton>
            </PaperSectionHeader>

            <PaperFlex direction="column" gap="full" fullWidth>
                <Show when={read.error()}>
                    {(err) => (
                        <PaperError
                            title={t("backups.loadFailed")}
                            error={err()}
                            action={{ label: t("common.tryAgain"), disabled: read.loading(), onClick: () => void load() }}
                        />
                    )}
                </Show>
                <Show when={!read.error() && problem()}>
                    {(why) => (
                        <>
                            <PaperError
                                title={t("backups.damaged")}
                                error={why()}
                                action={{ label: recovering() ? t("backups.settingAside") : t("backups.setAside"), disabled: recovering(), onClick: () => void recover() }}
                            />
                            <PaperText preset="hint" inset>
                                {t("backups.setAsideHint")}
                            </PaperText>
                        </>
                    )}
                </Show>
                <Show when={!read.value() && !read.error()}>
                    <PaperText preset="hint" inset>{t("backups.loading")}</PaperText>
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
                                                                {reconnecting() === location.id ? t("providers.waiting", { account: CLOUD_NAMES[kind()] }) : t("backups.reconnect")}
                                                            </PaperButton>
                                                        )}
                                                    </Show>
                                                    <Show when={reconnecting() === location.id}>
                                                        <PaperButton size="tiny" variant="text" onClick={() => void cancelReconnect()}>{t("common.cancel")}</PaperButton>
                                                    </Show>
                                                    <Show when={location.removable && reconnecting() !== location.id}>
                                                        <PaperButton icon size="tiny" title={t("computers.remove")} aria-label={t("computers.removeLabel", { name: location.label })} onClick={() => setRemoving(location)}>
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
                    {t("backups.hint")}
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
                title={t("backups.removeTitle")}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" disabled={removeBusy()} onClick={() => setRemoving(null)}>{t("common.cancel")}</PaperButton>
                        <PaperButton variant="danger" disabled={removeBusy()} onClick={() => void remove()}>{removeBusy() ? t("panels.removing") : t("panels.removeButton")}</PaperButton>
                    </>
                }
            >
                <PaperText preset="text">
                    {t.parts("backups.removeBody", { name: <strong>{removing()?.label}</strong> })}
                </PaperText>
            </PaperModal>
        </>
    );
};

export default BackupLocations;
