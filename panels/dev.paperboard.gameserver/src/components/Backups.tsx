import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { PaperButton, PaperError, PaperFlex, PaperIcon, PaperModal, PaperPageHeader, PaperQuote, PaperSectionHeader, PaperSelectMenu, PaperSelectMenuItem, PaperSettingItem, PaperSettingList, PaperText, PaperToggle, createRead, formatBytes, showError } from "@mileniumhq/paperui";
import { backupProgressText, isLocationAway, type BackupRecord } from "@mileniumhq/paperapi";
import { ROUTINE_BACKUP_HOURS, backupMaker, type BackupScheduleChoice } from "../backupSchedule";
import { useServer } from "../lib/server";
import { PANEL_ID } from "../service/contract";
import { errorMessage, type Outcome } from "../lib/failure";
import { createSaves } from "../lib/saves";
import { t } from "../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

// Backups of the whole server folder (worlds, settings, plugins, mods),
// made now or routinely by the panel's service on the server's computer's
// Paperboard Server, whether Paperboard is open or not. A running server keeps running
// with its saving paused while the folder is copied, or, for a game that
// can't be copied while it runs, is saved, stopped and started again.

const DEFAULT_SCHEDULE = { everyHours: 24, keep: 7 } as const;
const KEEP_CHOICES = [1, 2, 3, 5, 7, 10, 14, 30];

const everyText = (hours: number) =>
    hours === 1 ? t("backups.every.hour")
    : hours === 24 ? t("backups.every.day")
    : hours === 168 ? t("backups.every.week")
    : hours % 24 === 0 ? t("backups.every.days", { days: hours / 24 })
    : t("backups.every.hours", { hours });

/** all its files, and how much of them earlier backups didn't have */
const sizeText = (record: BackupRecord) =>
    record.needs.length === 0 ? formatBytes(record.size) : t("backups.sizeWithNew", { size: formatBytes(record.size), added: record.added === 0 ? t("backups.nothingNew") : formatBytes(record.added) });

const dateText = (iso: string) => new Date(iso).toLocaleString(currentLanguage(), { dateStyle: "medium", timeStyle: "short" });

export default function Backups(props: { active: boolean; whileRunning: "quiesce" | "offline" }) {
    const server = useServer();
    const ofServer = { target: server.id };
    const { backups: backupApi } = server.computer;
    // why the running backup's progress can't be heard; once it can again, what it missed is read again
    const [lost, setLost] = createSignal<string | null>(null);
    // The backups are looked up again each time the tab is shown: routine
    // backups happen while it is not. Each read keeps the rows it did not
    // change, so a reload rebuilds no backup's row. The server's running
    // backup or restore, made here, by a block or routinely, arrives as it
    // moves, and once it ends its backup and the schedule's last result are
    // read.
    const read = createRead(
        async () => {
            const [status, schedule] = await Promise.all([backupApi.status(PANEL_ID, ofServer), server.calls.readBackupSchedule()]);
            try {
                return { status, schedule, backups: status.location ? await backupApi.list(PANEL_ID, ofServer) : [], away: null };
            } catch (err) {
                // a drive that isn't plugged in has its backups on it: where they go, and the schedule, still show
                if (!isLocationAway(err)) throw err;
                return { status, schedule, backups: null, away: errorMessage(err) };
            }
        },
        {
            source: () => props.active,
            // made, deleted or kept elsewhere from another window, Drive or Settings too
            changed: (reload) => {
                const offs = [server.onChanged(reload), backupApi.onChanged(PANEL_ID, reload)];
                return () => offs.forEach((off) => off());
            },
            follow: (land) =>
                backupApi.onProgress(
                    PANEL_ID,
                    (change) => {
                        // another server's backup is that server's
                        if (change.target !== server.id) return;
                        land((prev) => prev && { ...prev, status: { ...prev.status, progress: change.progress } });
                        if (change.progress === null) void read.reload();
                    },
                    {
                        onLost: (why) => {
                            setLost(why);
                            if (why === null) void read.reload();
                        },
                    },
                ),
            message: errorMessage,
        },
    );
    const status = () => read.value()?.status ?? null;
    const backups = () => read.value()?.backups ?? null;
    const away = () => read.value()?.away ?? null;
    // devices are looked at only while someone listens: only while the drive is away, to see it come back
    createEffect(on(() => away() !== null, (isAway) => {
        if (isAway) onCleanup(server.computer.devices.onChanged(() => void read.reload()));
    }));
    const progress = () => status()?.progress ?? null;
    const load = read.reload;
    const [notice, setNotice] = createSignal<Outcome | null>(null);
    const [busy, setBusy] = createSignal<"create" | "location" | null>(null);

    // the routine schedule is one setting, its switch and both menus change
    // it; a backup made now and a new location take their turn with its
    // saves, so two location pickers never open at once
    const saves = createSaves({
        failed: (err) => showError(t("backups.scheduleSaveFailed"), errorMessage(err)),
        changed: () => setNotice(null),
    });

    const act = async (kind: "create" | "location", failTitle: string, work: () => Promise<Outcome | null>) => {
        if (busy()) return;
        setBusy(kind);
        setNotice(null);
        try {
            const done = await saves.run(work);
            if (done) setNotice(done);
        } catch (err) {
            showError(failTitle, errorMessage(err));
        } finally {
            // what the work changed is on screen before its button is back
            await load();
            setBusy(null);
        }
    };

    // a backup needs somewhere to go; the first one asks where, and the
    // location it chose is on screen (Kept in, Saved Backups) at once
    const ensureLocation = async (): Promise<boolean> => {
        if (status()?.location) return true;
        if ((await backupApi.chooseLocation(PANEL_ID, ofServer)).status !== "chosen") return false;
        await load();
        return true;
    };

    // a first choice has no earlier backups anywhere else to speak of
    const changeLocation = () => act("location", status()?.location ? t("backups.changeLocationFailed") : t("backups.chooseLocationFailed"), async () => {
        const first = !status()?.location;
        const result = await backupApi.chooseLocation(PANEL_ID, ofServer);
        if (result.status !== "chosen") return null;
        return first
            ? { title: t("backups.locationChosen.title"), message: t("backups.locationChosen.message", { location: result.location.label }) }
            : { title: t("backups.locationChanged.title"), message: t("backups.locationChanged.message", { location: result.location.label }) };
    });

    // "Backing up" once a backup runs: a first one waits on the location picker before it
    const backUpNow = () => act(status()?.location ? "create" : "location", t("backups.backUpFailed"), async () => {
        if (!(await ensureLocation())) return null;
        setBusy("create");
        const record = await server.calls.backUp({});
        return { title: t("backups.backedUp.title"), message: t("backups.backedUp.message", { size: sizeText(record) }) };
    });

    const schedule = () => read.value()?.schedule ?? null;
    const routine = saves.setting<BackupScheduleChoice | null>(
        "schedule",
        () => {
            const stored = schedule();
            return stored ? { everyHours: stored.everyHours, keep: stored.keep } : null;
        },
        async (next) => {
            // a first routine backup needs somewhere to go; closing the picker calls it off
            if (next && !(await ensureLocation())) return false;
            // only what was changed: another window may have changed the other
            const was = schedule();
            const saved = await server.calls.writeBackupSchedule({
                schedule: next && was
                    ? { ...(next.everyHours === was.everyHours ? {} : { everyHours: next.everyHours }), ...(next.keep === was.keep ? {} : { keep: next.keep }) }
                    : next,
            });
            read.set((prev) => prev && { ...prev, schedule: saved });
        },
    );
    const keepChoices = () => {
        const current = routine.value()?.keep;
        return current && !KEEP_CHOICES.includes(current) ? [...KEEP_CHOICES, current].sort((a, b) => a - b) : KEEP_CHOICES;
    };

    // Restore and Delete confirm in windows that stay mounted, so
    // PaperModal plays its own open and close.
    const [confirming, setConfirming] = createSignal<{ kind: "restore" | "delete"; record: BackupRecord } | null>(null);
    const [confirmOpen, setConfirmOpen] = createSignal(false);
    const [confirmBusy, setConfirmBusy] = createSignal(false);

    const ask = (kind: "restore" | "delete", record: BackupRecord) => {
        setConfirming({ kind, record });
        setConfirmOpen(true);
    };

    const confirm = async () => {
        const asked = confirming();
        if (!asked || confirmBusy()) return;
        setConfirmBusy(true);
        // a refusal is a toast over the dialog, which stays open
        let done = false;
        try {
            if (asked.kind === "restore") await server.calls.restoreBackup({ backupId: asked.record.id });
            else await server.calls.deleteBackup({ backupId: asked.record.id });
            done = true;
        } catch (err) {
            showError(asked.kind === "restore" ? t("backups.restoreFailed") : t("backups.deleteFailed"), errorMessage(err));
        } finally {
            setConfirmBusy(false);
        }
        if (!done) return;
        setConfirmOpen(false);
        setNotice(
            asked.kind === "restore"
                ? { title: t("backups.restored.title"), message: t("backups.restored.message", { date: dateText(asked.record.createdAt) }) }
                : { title: t("backups.deleted.title"), message: t("backups.deleted.message") },
        );
        await load();
    };

    /** a backup named in a sentence: its label, or when it was made */
    const named = (record: BackupRecord) => record.label && !backupMaker(record.label) ? record.label : null;
    const backupName = (record: BackupRecord) => named(record) ? t("backups.namedByLabel", { label: record.label! }) : t("backups.namedByDate", { date: dateText(record.createdAt) });
    const recordTitle = (record: BackupRecord) => named(record) ?? dateText(record.createdAt);
    const recordDetail = (record: BackupRecord) =>
        [backupMaker(record.label) ?? (record.label ? dateText(record.createdAt) : t("backups.madeByHand")), sizeText(record)].join(" · ");

    return (
        <>
            <PaperPageHeader icon="backup" title={t("backups.title")}>
                <PaperButton disabled={busy() !== null || progress() !== null || status() === null} onClick={() => void backUpNow()}>
                    <PaperIcon>{busy() === "create" || progress() ? "progress_activity" : "backup"}</PaperIcon>
                    {progress() ? backupProgressText(progress()!) : busy() === "create" ? t("backups.backingUp") : t("backups.backUpNow")}
                </PaperButton>
            </PaperPageHeader>

            {/* it hears the progress again by itself, and reads what it missed */}
            <Show when={lost()}>
                {(why) => <PaperError title={t("backups.progressLost")} error={why()} />}
            </Show>

            <Show when={notice()}>
                {(done) => (
                    <PaperQuote variant="success" icon="check" title={done().title}>{done().message}</PaperQuote>
                )}
            </Show>

            <PaperSettingList autoHeight>
                <PaperSettingItem
                    title={t("backups.keptIn.title")}
                    description={status()?.location ? t("backups.keptIn.location", { label: status()!.location!.label, detail: status()!.location!.detail }) : t("backups.keptIn.choose")}
                >
                    <PaperButton size="small" disabled={busy() !== null || status() === null} onClick={() => void changeLocation()}>
                        {status()?.location ? t("backups.keptIn.change") : t("backups.keptIn.chooseButton")}
                    </PaperButton>
                </PaperSettingItem>
                <PaperSettingItem
                    title={t("backups.routine.title")}
                    description={props.whileRunning === "quiesce" ? t("backups.routine.descriptionQuiesce") : t("backups.routine.descriptionOffline")}
                >
                    <PaperToggle
                        checked={routine.value() !== null}
                        disabled={status() === null}
                        onChange={(on) => routine.set(on ? { ...DEFAULT_SCHEDULE } : null)}
                    />
                </PaperSettingItem>
                <Show when={routine.value()}>
                    {(current) => (
                        <>
                            <PaperSettingItem title={t("backups.howOften")}>
                                <PaperSelectMenu
                                    name="backupEvery"
                                    value={String(current().everyHours)}
                                    onValueChange={(value) => routine.set({ everyHours: Number(value) as BackupScheduleChoice["everyHours"], keep: current().keep })}
                                >
                                    <For each={[...ROUTINE_BACKUP_HOURS]}>
                                        {(hours) => <PaperSelectMenuItem value={String(hours)}>{everyText(hours)}</PaperSelectMenuItem>}
                                    </For>
                                </PaperSelectMenu>
                            </PaperSettingItem>
                            <PaperSettingItem title={t("backups.keep.title")} description={t("backups.keep.description")}>
                                <PaperSelectMenu
                                    name="backupKeep"
                                    value={String(current().keep)}
                                    onValueChange={(value) => routine.set({ everyHours: current().everyHours, keep: Number(value) })}
                                >
                                    <For each={keepChoices()}>
                                        {(keep) => <PaperSelectMenuItem value={String(keep)}>{t("backups.keep.newest", { count: keep })}</PaperSelectMenuItem>}
                                    </For>
                                </PaperSelectMenu>
                            </PaperSettingItem>
                        </>
                    )}
                </Show>
                <Show when={schedule()}>
                    {(stored) => (
                        <PaperFlex direction="column" gap="half" padding="full">
                            <PaperText size={2} color="text-subtle">
                                {stored().waiting === undefined
                                    ? t("backups.next.at", { date: dateText(stored().nextRunAt) })
                                    : status()?.location
                                      ? t("backups.next.pluggedIn", { location: status()!.location!.label })
                                      : stored().waiting}
                            </PaperText>
                            <Show when={stored().last}>
                                {(last) => (
                                    <PaperText size={2} color={last().ok ? "text-subtle" : "danger-ink"}>
                                        {last().ok
                                            ? t("backups.last.ok", { date: dateText(last().at) })
                                            : t("backups.last.failed", { date: dateText(last().at), reason: last().message ?? t("backups.last.noReason") })}
                                    </PaperText>
                                )}
                            </Show>
                        </PaperFlex>
                    )}
                </Show>
            </PaperSettingList>

            <PaperFlex direction="column" gap="half" fullWidth>
                <PaperSectionHeader icon="history" title={t("backups.saved")} count={backups()?.length || undefined} />
                {/* above the backups read before, which stay on screen */}
                <Show when={!read.error() && away()}>
                    {(why) => (
                        <PaperFlex paddingX="full">
                            <PaperText size={2} color="text-subtle">{why()}</PaperText>
                        </PaperFlex>
                    )}
                </Show>
                <Show when={read.error()}>
                    {(err) => (
                        <PaperError
                            title={t("backups.loadFailed")}
                            error={err()}
                            action={{ label: t("backups.tryAgain"), disabled: read.loading(), onClick: () => void load() }}
                        />
                    )}
                </Show>
                <Show
                    when={backups()}
                    fallback={
                        <Show when={read.error() === null && !away()}>
                            <PaperFlex paddingX="full"><PaperText size={2} color="text-subtle">{t("backups.loading")}</PaperText></PaperFlex>
                        </Show>
                    }
                >
                    {(list) => (
                        <Show
                            when={list().length > 0}
                            fallback={
                                // under the header's title, which sits in from the card edge by a gap
                                <PaperFlex paddingX="full">
                                    <PaperText size={2} color="text-subtle">
                                        {status()?.location ? t("backups.none.here") : t("backups.none.chooseFirst")}
                                    </PaperText>
                                </PaperFlex>
                            }
                        >
                            <PaperSettingList autoHeight>
                                <For each={list()}>
                                    {(record) => (
                                        <PaperSettingItem title={recordTitle(record)} description={recordDetail(record)}>
                                            <PaperFlex direction="row" gap="half">
                                                <PaperButton size="small" disabled={busy() !== null} onClick={() => ask("restore", record)}>{t("backups.restore")}</PaperButton>
                                                <PaperButton size="small" icon variant="text" title={t("backups.deleteBackup")} aria-label={t("backups.deleteBackup")}
                                                    disabled={busy() !== null} onClick={() => ask("delete", record)}>
                                                    <PaperIcon>delete</PaperIcon>
                                                </PaperButton>
                                            </PaperFlex>
                                        </PaperSettingItem>
                                    )}
                                </For>
                            </PaperSettingList>
                        </Show>
                    )}
                </Show>
            </PaperFlex>

            <PaperModal
                open={confirmOpen()}
                title={confirming() ? confirming()!.kind === "delete" ? t("backups.confirmDelete", { name: backupName(confirming()!.record) }) : t("backups.confirmRestore", { name: backupName(confirming()!.record) }) : ""}
                size="small"
                onClose={() => { if (!confirmBusy()) setConfirmOpen(false); }}
                footer={
                    <>
                        <PaperButton variant="text" disabled={confirmBusy()} onClick={() => setConfirmOpen(false)}>{t("common.cancel")}</PaperButton>
                        <PaperButton variant="danger" disabled={confirmBusy()} onClick={() => void confirm()}>
                            {confirmBusy()
                                ? confirming()?.kind === "delete" ? t("backups.deleting") : t("backups.restoring")
                                : confirming()?.kind === "delete" ? t("common.delete") : t("backups.restore")}
                        </PaperButton>
                    </>
                }
            >
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="body">
                        {confirming()?.kind === "delete"
                            ? t("backups.deleteBody", { location: status()?.location?.label ?? t("backups.itsLocation") })
                            : confirming() ? t("backups.restoreBodyDated", { date: dateText(confirming()!.record.createdAt) }) : t("backups.restoreBody")}
                    </PaperText>
                </PaperFlex>
            </PaperModal>
        </>
    );
}
