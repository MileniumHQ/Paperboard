import { createSignal, For, Show } from "solid-js";
import { PaperButton, PaperError, PaperFlex, PaperLoader, PaperModal, PaperSelector, PaperSelectorItem, PaperText, createAction, createRead, formatBytes, showError } from "@mileniumhq/paperui";
import { onComputer, errorMessage } from "@mileniumhq/paperapi";
import { PANEL_ID, type SavedFlows } from "./panel";
import type { Notice } from "./bridge";
import { flowFileText, MAX_FLOW_FILE_BYTES, parseFlowFile } from "./lib/flowFile";
import { t } from "./lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

const flowFileFilters = () => [{ name: t("file.filterName"), extensions: ["json"] }];

const stacksText = (file: SavedFlows) => t("file.stacks", { count: file.workspace.blocks?.blocks.length ?? 0 });

// a name a file can have on any computer
const fileName = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim() || t("file.defaultName");

const dateText = (iso: string) => new Date(iso).toLocaleString(currentLanguage(), { dateStyle: "medium", timeStyle: "short" });

// The File and Backup menus' work: a
// project's flows out to a file and back in, and backups of everything
// Blocks keeps (every project and its flows). The operations go in the
// menus; the Load Backup window is drawn by the returned component.
export function createFileActions(props: {
    /** the project's computer, whose files and backups these are */
    computer: string;
    /** the project's name, which an exported file is named after */
    name: () => string;
    loaded: () => boolean;
    snapshot: () => SavedFlows;
    /** adds the file's flows below the canvas's and saves */
    add: (flows: SavedFlows) => Promise<void>;
    /** saves the latest edits now; false with a reason when they did not save */
    flush: () => Promise<{ ok: true } | { ok: false; message: string }>;
    /** shows the flows the service has now */
    reload: () => Promise<void>;
    onNotice: (notice: Notice) => void;
}) {
    const { files: fileApi, backups: backupApi } = onComputer(props.computer);
    // this window's own temporary file names, so two windows never share one
    const clientId = crypto.randomUUID();
    // one at a time; what fails is a toast
    const changes = createAction();
    const busy = changes.busy;

    const run = async (titles: { done: string; failed: string }, work: () => Promise<string | null>) => {
        if (busy()) return;
        await changes.run(titles.failed, async () => {
            const done = await work();
            if (done) props.onNotice({ kind: "done", title: titles.done, text: done });
        });
    };

    // the export and import copy through a file in Blocks' own storage,
    // which is removed again whatever happens: a removal that fails is said
    // too, after what the work itself did
    const removedAfter = async <T,>(path: string, work: () => Promise<T>): Promise<T> => {
        let done: T;
        try {
            done = await work();
        } catch (err) {
            await fileApi.delete(path, PANEL_ID).catch((why: unknown) => {
                throw new Error(t("file.tempKeptToo", { error: errorMessage(err), path, reason: errorMessage(why) }));
            });
            throw err;
        }
        await fileApi.delete(path, PANEL_ID).catch((why: unknown) => {
            throw new Error(t("file.tempKept", { path, reason: errorMessage(why) }));
        });
        return done;
    };
    const exportFlows = () => run({ done: t("file.exported"), failed: t("file.exportFailed") }, async () => {
        const path = `flows-export-${clientId}.json`;
        // what is exported is what is saved, so the latest edits go first
        const saved = await props.flush();
        if (!saved.ok) throw new Error(t("file.exportUnsaved", { reason: saved.message }));
        await fileApi.write(path, flowFileText(props.snapshot()), PANEL_ID);
        const result = await removedAfter(path, () => fileApi.exportFile(path, PANEL_ID, { suggestedName: `${fileName(props.name())}.json`, filters: flowFileFilters() }));
        return result.status === "exported" ? t("file.exportedTo", { name: result.name }) : null;
    });

    const importFlows = () => run({ done: t("file.imported"), failed: t("file.importFailed") }, async () => {
        if (!props.loaded()) throw new Error(t("file.notLoaded"));
        const path = `flows-import-${clientId}.json`;
        const result = await fileApi.importFile(path, PANEL_ID, { filters: flowFileFilters() });
        if (result.status === "canceled") return null;
        const text = await removedAfter(path, async () => {
            if (result.bytes > MAX_FLOW_FILE_BYTES) throw new Error(t("file.tooBig"));
            return fileApi.read(path, PANEL_ID);
        });
        if (text === null) throw new Error(t("file.unreadable"));
        const file = parseFlowFile(text);
        await props.add(file);
        return t("file.added", { stacks: stacksText(file), name: result.name });
    });

    // a backup needs somewhere to go; the first one asks where
    const ensureLocation = async (): Promise<boolean> => {
        const status = await backupApi.status(PANEL_ID);
        if (status.location) return true;
        return (await backupApi.chooseLocation(PANEL_ID)).status === "chosen";
    };

    const createBackup = () => run({ done: t("file.backupMade"), failed: t("file.backupFailed") }, async () => {
        if (!(await ensureLocation())) return null;
        const saved = await props.flush();
        if (!saved.ok) throw new Error(t("file.backupUnsaved", { reason: saved.message }));
        const record = await backupApi.create(PANEL_ID);
        return t("file.backedUp", { size: formatBytes(record.size) });
    });

    // Load Backup: the list, the chosen one, and where they are kept. The
    // window stays mounted so PaperModal plays its own open and close.
    const [loadOpen, setLoadOpen] = createSignal(false);
    const [chosen, setChosen] = createSignal("");
    const [restoring, setRestoring] = createSignal(false);
    // the backups, read each time the window opens and again while it's open when
    // they or where they're kept change (another window, Drive or Settings); the
    // newest is chosen until one is picked
    const listing = createRead(async () => {
        const [status, list] = await Promise.all([backupApi.status(PANEL_ID), backupApi.list(PANEL_ID)]);
        return { status, list };
    }, { source: loadOpen, changed: (reload) => backupApi.onChanged(PANEL_ID, reload) });
    const backups = () => listing.value()?.list ?? null;
    const selected = () => {
        const list = backups() ?? [];
        return list.some((b) => b.id === chosen()) ? chosen() : list[0]?.id ?? "";
    };
    // Try again shows the read going out
    const listFailure = () => (listing.loading() ? null : listing.error());
    // the list as it is now: none of the last one is left to load from
    const loadBackups = () => {
        setChosen("");
        listing.set(undefined);
        void listing.reload();
    };

    const openLoad = async () => {
        if (busy()) return;
        setRestoring(false);
        try {
            if (!(await ensureLocation())) return;
        } catch (err) {
            props.onNotice({ kind: "failed", title: t("file.openFailed"), text: errorMessage(err) });
            return;
        }
        loadBackups();
        setLoadOpen(true);
    };

    const changeLocation = async () => {
        try {
            if ((await backupApi.chooseLocation(PANEL_ID)).status === "chosen") loadBackups();
        } catch (err) {
            showError(t("file.locationFailed"), err);
        }
    };

    const restore = async () => {
        const record = backups()?.find((b) => b.id === selected());
        if (!record) return;
        setRestoring(true);
        try {
            // a save still going would land over the backup: it goes first. Whether it saves
            // doesn't matter, as the backup replaces the canvas either way
            await props.flush();
            await backupApi.restore(PANEL_ID, record.id);
        } catch (err) {
            showError(t("file.loadFailed"), err);
            setRestoring(false);
            return;
        }
        setLoadOpen(false);
        setRestoring(false);
        try {
            await props.reload();
            props.onNotice({ kind: "done", title: t("file.loaded"), text: t("file.loadedFrom", { date: dateText(record.createdAt) }) });
        } catch (err) {
            props.onNotice({ kind: "failed", title: t("file.showFailed"), text: t("file.showFailedText", { error: errorMessage(err) }) });
        }
    };

    // always mounted: the modal opens and closes through its open prop
    function LoadBackupModal() {
        return <PaperModal
            open={loadOpen()}
            title={t("file.loadTitle")}
            size="small"
            onClose={() => { if (!restoring()) setLoadOpen(false); }}
            footer={
                <>
                    <PaperButton variant="text" disabled={restoring()} onClick={() => setLoadOpen(false)}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="danger" disabled={restoring() || !selected()} onClick={() => void restore()}>
                        {restoring() ? t("file.loading") : t("file.loadButton")}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="half">
                <PaperText preset="text">{t("file.loadWarning")}</PaperText>
                <Show
                    when={backups()}
                    fallback={
                        <Show when={listFailure()} fallback={<PaperLoader loaderStatus="indeterminate" size="small" label={t("file.loadingBackups")} />}>
                            {(err) => <PaperError title={t("file.listFailed")} error={err()} action={{ label: t("common.tryAgain"), onClick: loadBackups }} />}
                        </Show>
                    }
                >
                    {(list) => (
                        <Show when={list().length > 0} fallback={<PaperText preset="hint">{t("file.none")}</PaperText>}>
                            <PaperSelector name="blocks-backup" value={selected()} onValueChange={(value) => setChosen(String(value))}>
                                <For each={list()}>
                                    {(record) => (
                                        <PaperSelectorItem value={record.id} icon="history" description={formatBytes(record.size)}>
                                            {record.label || dateText(record.createdAt)}
                                        </PaperSelectorItem>
                                    )}
                                </For>
                            </PaperSelector>
                        </Show>
                    )}
                </Show>
                <Show when={listing.value()?.status.location}>
                    {(location) => (
                        <PaperFlex direction="row" align="center" justify="space-between" gap="half" fullWidth>
                            <PaperText preset="hint">{t("file.keptIn", { location: location().label })}</PaperText>
                            <PaperButton size="tiny" variant="text" disabled={restoring()} onClick={() => void changeLocation()}>{t("file.change")}</PaperButton>
                        </PaperFlex>
                    )}
                </Show>
            </PaperFlex>
        </PaperModal>;
    }

    return { busy, exportFlows, importFlows, createBackup, openLoad, LoadBackupModal };
}
