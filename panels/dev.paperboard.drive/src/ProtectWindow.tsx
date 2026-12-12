// Backing a folder up: where its backups go, how often they're made and how
// many are kept. Opened for a folder that isn't backed up yet, it begins it.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { backupProgressText, onComputer, type BackupStatus } from "@mileniumhq/paperapi";
import {
    createRead,
    paperFileViewDate,
    PaperButton,
    PaperError,
    PaperFlex,
    PaperModal,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
    showError,
    showToast,
} from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { baseOf, BACKUP_HOURS, PANEL_ID, type Protected } from "./lib/contract";
import { t } from "./lang";
import type { PlacedPlace, PlacedProtected, Places } from "./places";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

const KEEPS = [3, 7, 14, 30, 60, 100];
const DEFAULTS = { everyHours: 24, keep: 14 };

const everyText = (hours: number) => (hours === 1 ? t("protect.everyHour") : hours === 24 ? t("protect.everyDay") : hours === 168 ? t("protect.everyWeek") : t("protect.everyHours", { count: hours }));

/** A folder to back up, or one that is: its place may be gone. */
export interface ToProtect {
    computer: string;
    place: string;
    placeKey: string;
    path: string;
    name: string;
}

export const toProtect = (place: PlacedPlace, path: string): ToProtect => ({ computer: place.computer, place: place.id, placeKey: place.key, path, name: path === "" ? place.title : baseOf(path) });

/** What a folder that's backed up is called: an unplugged disk has no place to ask. */
export const protectedName = (places: Places, one: PlacedProtected) => (one.path !== "" ? baseOf(one.path) : (places.find(one.placeKey)?.title ?? one.disk?.name ?? t("protect.aFolder")));

/** How it is going, in one line. */
export function protectedNote(one: Protected): string {
    if (one.last?.error) return t("protect.lastFailedWhy", { error: one.last.error });
    const last = one.last ? t("protect.lastBackedUp", { when: when(one.last.at) }) : "";
    return [last, one.next <= Date.now() ? t("protect.nextSoon") : t("protect.next", { when: when(one.next) })].filter(Boolean).join(" ");
}

export default function ProtectWindow(props: { of: ToProtect | null; places: Places; onClose: () => void; /** null while its place can't be looked into */ onVersions: ((of: ToProtect) => void) | null }) {
    // what it says stays while it leaves
    const of = createMemo<ToProtect | null>((last) => props.of ?? last, null);
    const name = () => of()?.name ?? "";
    const folder = () => (of() ? props.places.protectedAt(of()!.placeKey, of()!.path) : undefined);
    const target = () => {
        const one = folder();
        return one ? { target: one.id } : {};
    };
    const [busy, setBusy] = createSignal<"protect" | "now" | "location" | "stop" | null>(null);
    const [choice, setChoice] = createSignal(DEFAULTS);
    createEffect(on(() => props.of, (opened) => opened && setChoice(DEFAULTS)));
    const shown = () => {
        const one = folder();
        return one ? { everyHours: one.everyHours, keep: one.keep } : choice();
    };

    const status = createRead(
        (source: string) => {
            const [computer, id] = source.split("\n");
            return onComputer(computer!).backups.status(PANEL_ID, id ? { target: id } : {});
        },
        {
            source: () => (props.of ? `${props.of.computer}\n${folder()?.id ?? ""}` : null),
        },
    );
    // the window is there before it is opened: it hears the computer it is open for
    createEffect(
        on(
            () => props.of?.computer,
            (computer) => {
                if (computer === undefined) return;
                const { backups } = onComputer(computer);
                onCleanup(backups.onChanged(PANEL_ID, () => void status.reload()));
                onCleanup(
                    backups.onProgress(PANEL_ID, ({ target: moved, progress }) => {
                        if (moved === (folder()?.id ?? null)) status.set((was: BackupStatus | undefined) => was && { ...was, progress });
                    }),
                );
            },
        ),
    );
    const location = () => status.value()?.location ?? null;

    /** one at a time: a press while another is under way does nothing */
    async function act(what: NonNullable<ReturnType<typeof busy>>, failed: string, work: (opened: ToProtect) => Promise<void>) {
        const opened = props.of;
        if (busy() || !opened) return;
        setBusy(what);
        try {
            await work(opened);
        } catch (err) {
            showError(failed, err);
        } finally {
            setBusy(null);
        }
    }
    const choose = async (opened: ToProtect) => {
        const result = await onComputer(opened.computer).backups.chooseLocation(PANEL_ID, target());
        await status.reload();
        return result.status === "chosen";
    };
    const changeLocation = () => act("location", t("protect.locationFailed"), async (opened) => void (await choose(opened)));
    const protect = () =>
        act("protect", t("protect.failed", { name: name() }), async (opened) => {
            // a first backup needs somewhere to go: closing that window calls it off
            if (!location() && !(await choose(opened))) return;
            await driveOn(opened.computer).calls.protect({ place: opened.place, path: opened.path, ...choice() });
            showToast({ title: t("protect.started", { name: name() }), icon: "shield", variant: "success" });
        });
    const backUpNow = () =>
        act("now", t("protect.failed", { name: name() }), async (opened) => {
            const one = folder();
            if (one) await driveOn(opened.computer).calls.backUp({ id: one.id });
        });
    const [stopping, setStopping] = createSignal(false);
    const stop = () =>
        act("stop", t("protect.stopFailed", { name: name() }), async (opened) => {
            const one = folder();
            setStopping(false);
            if (!one) return;
            await driveOn(opened.computer).calls.unprotect({ id: one.id });
            props.onClose();
            showToast({ title: t("protect.stopped", { name: name() }), message: t("protect.stoppedNote"), icon: "remove_moderator" });
        });

    // the menus flip at once, and say what is so if it couldn't be saved
    let saving: Promise<void> = Promise.resolve();
    const [asked, setAsked] = createSignal<Partial<typeof DEFAULTS>>({});
    const change = (next: Partial<typeof DEFAULTS>) => {
        const one = folder();
        if (!one) return void setChoice((was) => ({ ...was, ...next }));
        setAsked((was) => ({ ...was, ...next }));
        saving = saving.then(async () => {
            try {
                await driveOn(one.computer).calls.protectChange({ id: one.id, ...next });
            } catch (err) {
                showError(t("protect.changeFailed"), err);
                setAsked({});
            }
        });
    };
    createEffect(on(() => [folder()?.everyHours, folder()?.keep], () => setAsked({}), { defer: true }));
    const value = () => ({ ...shown(), ...asked() });
    const keeps = () => (KEEPS.includes(value().keep) ? KEEPS : [...KEEPS, value().keep].sort((a, b) => a - b));

    const note = () => {
        const one = folder();
        const running = status.value()?.progress;
        if (running) return backupProgressText(running);
        // why one failed is said above
        return one && protectedNote({ ...one, last: one.last?.error === null ? one.last : null });
    };

    return (
        <>
            <PaperModal
                open={props.of !== null}
                onClose={props.onClose}
                title={folder() ? t("protect.titleBackedUp", { name: name() }) : t("protect.title", { name: name() })}
                footer={
                    <Show
                        when={folder()}
                        fallback={
                            <>
                                <PaperButton variant="text" onClick={props.onClose}>
                                    {t("common.cancel")}
                                </PaperButton>
                                <PaperButton variant="primary" disabled={busy() !== null || status.loading()} onClick={() => void protect()}>
                                    {t("protect.backUp")}
                                </PaperButton>
                            </>
                        }
                    >
                        <PaperButton variant="text" disabled={busy() !== null} onClick={() => setStopping(true)}>
                            {t("protect.stop")}
                        </PaperButton>
                        <PaperFlex flex />
                        <Show when={props.onVersions}>
                            {(onVersions) => (
                                <PaperButton variant="text" onClick={() => of() && onVersions()(of()!)}>
                                    {t("protect.earlierVersions")}
                                </PaperButton>
                            )}
                        </Show>
                        <PaperButton variant="primary" disabled={busy() !== null || !!status.value()?.progress} onClick={() => void backUpNow()}>
                            {busy() === "now" ? t("protect.backingUp") : t("protect.backUpNow")}
                        </PaperButton>
                    </Show>
                }
            >
                <PaperFlex direction="column" gap="full">
                    <PaperText preset="body" color="text-muted">
                        {t("protect.intro", { name: name() })}
                    </PaperText>
                    <Show when={folder()?.last?.error}>
                        {(why) => <PaperError title={t("browser.lastBackupFailed")} error={why()} />}
                    </Show>
                    <PaperSettingList autoHeight>
                        <PaperSettingItem title={t("protect.keptIn")} description={location() ? t("protect.location", { name: location()!.label, detail: location()!.detail }) : (status.error() ?? t("protect.chooseLocation"))}>
                            <PaperButton variant="text" size="small" disabled={busy() !== null || status.loading()} onClick={() => void changeLocation()}>
                                {location() ? t("protect.change") : t("protect.choose")}
                            </PaperButton>
                        </PaperSettingItem>
                        <PaperSettingItem title={t("protect.howOften")}>
                            <PaperSelectMenu name="driveBackupEvery" value={String(value().everyHours)} onValueChange={(to) => change({ everyHours: Number(to) })}>
                                <For each={[...BACKUP_HOURS]}>{(hours) => <PaperSelectMenuItem value={String(hours)}>{everyText(hours)}</PaperSelectMenuItem>}</For>
                            </PaperSelectMenu>
                        </PaperSettingItem>
                        <PaperSettingItem title={t("protect.keep")} description={t("protect.keepNote")}>
                            <PaperSelectMenu name="driveBackupKeep" value={String(value().keep)} onValueChange={(to) => change({ keep: Number(to) })}>
                                <For each={keeps()}>{(keep) => <PaperSelectMenuItem value={String(keep)}>{t("protect.newest", { count: keep })}</PaperSelectMenuItem>}</For>
                            </PaperSelectMenu>
                        </PaperSettingItem>
                    </PaperSettingList>
                    <Show when={note()}>
                        {(text) => (
                            <PaperText preset="caption" color="text-muted" role="status">
                                {text()}
                            </PaperText>
                        )}
                    </Show>
                </PaperFlex>
            </PaperModal>
            <PaperModal
                open={stopping()}
                onClose={() => setStopping(false)}
                title={t("protect.stopTitle", { name: name() })}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setStopping(false)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton variant="danger" autofocus onClick={() => void stop()}>
                            {t("protect.stop")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">{t("protect.stopBody")}</PaperText>
            </PaperModal>
        </>
    );
}

/** A date inside a sentence. */
function when(ms: number): string {
    const tomorrow = new Date(Date.now() + 86_400_000).toDateString() === new Date(ms).toDateString();
    if (!tomorrow) return paperFileViewDate(ms, { withTime: true, inSentence: true });
    return t("protect.tomorrowAt", { time: new Date(ms).toLocaleTimeString(currentLanguage(), { hour: "numeric", minute: "2-digit" }) });
}
