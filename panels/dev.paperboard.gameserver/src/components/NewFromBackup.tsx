import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import {
    PaperButton,
    PaperComputerSelect,
    PaperEmptyState,
    PaperError,
    PaperFlex,
    PaperInput,
    PaperList,
    PaperListItem,
    PaperModal,
    PaperQuote,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperText,
    createRead,
    formatBytes,
    showError,
    showToast,
} from "@mileniumhq/paperui";
import { backupProgressText, onComputer, type BackupLocation, type BackupProgress } from "@mileniumhq/paperapi";
import { backedUpServers, type BackedUpServer, type KeptBackup } from "../backedUpServers";
import { backupMaker } from "../backupSchedule";
import { PANEL_ID, SERVER_NAME_MAX, createServerId } from "../servers";
import { panelOn } from "../lib/api";
import { errorMessage } from "../lib/failure";
import type { ServerRef, Servers } from "../lib/servers";
import { t } from "../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

const dateText = (iso: string) => new Date(iso).toLocaleString(currentLanguage(), { dateStyle: "medium", timeStyle: "short" });
const named = ({ record }: KeptBackup) => (record.label && !backupMaker(record.label) ? record.label : null);
const labelOf = (kept: KeptBackup) => named(kept) ?? dateText(kept.record.createdAt);
const detailOf = (kept: KeptBackup) => [named(kept) ? dateText(kept.record.createdAt) : null, formatBytes(kept.record.size), kept.location.label].filter(Boolean).join(" · ");

/**
 * New server's From a Backup: the servers the chosen computer reaches backups
 * of, whichever computer they ran on. A restore goes on when the window is
 * closed, and says how it ended.
 */
export default function NewFromBackup(props: { open: boolean; /** the key of the one it opens on */ server: string | null; servers: Servers; onClose(): void; onOpen(server: ServerRef): void }) {
    const connected = () => props.servers.computers().filter((computer) => computer.status === "connected" && !computer.state?.serversError);
    const [chosen, setChosen] = createSignal<string | null>(null);
    const runsOn = createMemo(() => connected().find((computer) => computer.id === chosen())?.id);
    // what a computer reaches: another's answer is not this one's
    const read = createRead(
        async (computer: string) => {
            const locations = await onComputer(computer).backups.everywhere(PANEL_ID);
            return {
                computer,
                servers: backedUpServers(locations),
                unread: locations.flatMap(({ location, error }) => (error === null ? [] : [{ key: location.id, location, error }])),
            };
        },
        { source: () => props.open && runsOn(), key: "key", message: errorMessage },
    );
    createEffect(on([() => props.open, runsOn], ([open, computer]) => {
        if (!open || computer === undefined) return;
        onCleanup(onComputer(computer).backups.onChanged(PANEL_ID, () => void read.reload()));
    }));
    const found = () => (read.value()?.computer === runsOn() ? read.value() : undefined);
    const [picked, setPicked] = createSignal<string | null>(null);
    const server = createMemo<BackedUpServer | undefined>(() => found()?.servers.find(({ key }) => key === picked()));
    const [backupId, setBackupId] = createSignal<string | null>(null);
    const backup = createMemo<KeptBackup | undefined>(() => server()?.backups.find(({ record }) => record.id === backupId()));
    const [name, setName] = createSignal("");
    // a server just picked starts on its newest backup and its own name
    createEffect(on(() => server()?.key, () => {
        setBackupId(server()?.backups[0]?.record.id ?? null);
        setName(server()?.name ?? "");
    }));
    createEffect(on(() => props.open, (open) => {
        if (!open || restoring()) return;
        setChosen((connected().find((computer) => computer.isThis) ?? connected()[0])?.id ?? null);
        setPicked(props.server);
    }));
    // the ones that can be read again: a computer that's off is heard of when it's back
    const off = (location: BackupLocation) => location.kind === "computer";
    const failed = () => found()?.unread.filter(({ location }) => !off(location)) ?? [];
    const away = () => found()?.unread.filter(({ location }) => off(location)) ?? [];

    const [restoring, setRestoring] = createSignal<{ computer: string; id: string } | null>(null);
    const [progress, setProgress] = createSignal<BackupProgress | null>(null);
    createEffect(on(restoring, (now) => {
        setProgress(null);
        if (!now) return;
        onCleanup(onComputer(now.computer).backups.onProgress(PANEL_ID, (change) => {
            if (change.target === now.id) setProgress(change.progress);
        }));
    }));
    const ready = () => !restoring() && runsOn() !== undefined && backup() !== undefined && name().trim() !== "";
    const restore = async () => {
        const computer = runsOn();
        const from = backup();
        if (!ready() || computer === undefined || !from) return;
        const id = createServerId();
        const called = name().trim();
        setRestoring({ computer, id });
        const panel = panelOn(computer);
        try {
            try {
                await panel.calls.addServerFromBackup({ id, name: called, backupId: from.record.id, target: from.record.target!, locationId: from.location.id });
            } catch (err) {
                showError(t("newFromBackup.restoreFailedTitle", { name: called }), errorMessage(err));
                return;
            } finally {
                setRestoring(null);
            }
            if (!props.open) {
                showToast({ variant: "success", icon: "check", title: t("newFromBackup.restoredTitle", { name: called }), message: t("newFromBackup.restoredMessage") });
                return;
            }
            try {
                // in the list before its page opens
                await panel.state.refresh();
                props.onOpen({ server: id, computer });
            } catch (err) {
                showError(t("newFromBackup.openFailedTitle"), errorMessage(err));
            } finally {
                props.onClose();
            }
        } finally {
            panel.state.dispose();
        }
    };

    return (
        <PaperModal
            open={props.open}
            onClose={props.onClose}
            title={t("newFromBackup.title")}
            footer={
                <>
                    <PaperButton variant="text" onClick={() => props.onClose()}>{restoring() ? t("common.close") : t("common.cancel")}</PaperButton>
                    <PaperButton disabled={!ready()} onClick={() => void restore()}>
                        {progress() ? backupProgressText(progress()!) : restoring() ? t("newFromBackup.restoring") : t("newFromBackup.restore")}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="full" fullWidth>
                <PaperComputerSelect
                    fullWidth
                    label={t("newFromBackup.runsOn")}
                    disabled={restoring() !== null}
                    computers={props.servers.computers()}
                    value={chosen() ?? undefined}
                    onValueChange={(id) => {
                        setChosen(id);
                        setPicked(null);
                    }}
                />
                <Show when={read.error()}>
                    {(err) => <PaperError title={t("newFromBackup.lookFailedTitle")} error={err()} action={{ label: t("newFromBackup.tryAgain"), disabled: read.loading(), onClick: () => void read.reload() }} />}
                </Show>
                <For each={failed()}>
                    {({ location, error }) => <PaperError title={t("newFromBackup.readFailedTitle", { location: location.label })} error={error} action={{ label: t("newFromBackup.tryAgain"), disabled: read.loading(), onClick: () => void read.reload() }} />}
                </For>
                <For each={away()}>
                    {({ location }) => (
                        <PaperQuote variant="monochrome" icon="cloud_off" title={t("newFromBackup.unreachableTitle", { location: location.label })}>
                            {t("newFromBackup.unreachableBody")}
                        </PaperQuote>
                    )}
                </For>
                <Show when={found()} fallback={<Show when={read.error() === null}><PaperText size={2} color="text-subtle">{t("newFromBackup.looking")}</PaperText></Show>}>
                    {(all) => (
                        <Show
                            when={all().servers.length > 0}
                            fallback={
                                <Show when={all().unread.length === 0}>
                                    <PaperEmptyState icon="backup" title={t("newFromBackup.emptyTitle")} description={t("newFromBackup.emptyDescription")} />
                                </Show>
                            }
                        >
                            <PaperList standalone name="backedUpServer" value={picked() ?? ""} onValueChange={(key) => { if (!restoring()) setPicked(String(key)); }}>
                                <For each={all().servers}>
                                    {(each) => (
                                        <PaperListItem value={each.key} icon="dns" description={t("newFromBackup.serverDescription", { computer: each.computer.name, date: dateText(each.backups[0]!.record.createdAt) })}>
                                            {each.name}
                                        </PaperListItem>
                                    )}
                                </For>
                            </PaperList>
                        </Show>
                    )}
                </Show>
                <Show when={server()}>
                    {(of) => (
                        <>
                            <PaperSelectMenu name="backup" label={t("newFromBackup.backup")} fullWidth disabled={restoring() !== null} value={backupId() ?? ""} onValueChange={(id) => setBackupId(String(id))}>
                                <For each={of().backups}>
                                    {(each) => <PaperSelectMenuItem value={each.record.id} description={detailOf(each)}>{labelOf(each)}</PaperSelectMenuItem>}
                                </For>
                            </PaperSelectMenu>
                            <PaperInput fullWidth label={t("newFromBackup.serverName")} maxLength={SERVER_NAME_MAX} disabled={restoring() !== null} value={name()} onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter") void restore(); }} />
                            <PaperText size={2} color="text-subtle">
                                {t("newFromBackup.restoredNote")}
                            </PaperText>
                        </>
                    )}
                </Show>
            </PaperFlex>
        </PaperModal>
    );
}
