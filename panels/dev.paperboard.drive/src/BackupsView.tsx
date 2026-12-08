// One panel's backups, as files: a folder for each thing it backs up, and an
// archive for each backup. They're kept where they were made, so they can't
// be renamed, moved or dropped onto; dragged out, they are copied.
import { batch, createEffect, createMemo, createSignal, For, mapArray, on, Show } from "solid-js";
import { onComputer } from "@mileniumhq/paperapi";
import {
    ancestorPaths,
    createPlace,
    dismissToast,
    formatBytes,
    PaperButton,
    PaperContextMenu,
    PaperContextMenuHeader,
    PaperContextMenuItem,
    PaperEmptyState,
    PaperFileView,
    PaperFlex,
    PaperIcon,
    PaperKeyValue,
    PaperKeyValueList,
    PaperModal,
    PaperQuote,
    PaperText,
    showError,
    showToast,
    useContextMenuState,
    type PaperFileViewEntry,
    type PaperFileViewRef,
    type PaperFileViewSort,
} from "@mileniumhq/paperui";
import type { BackedUpPanel, Backups } from "./backups";
import { driveOn } from "./client";
import { backupRef, locationAsSeen, type KeptBackup } from "./lib/backupFiles";
import { PANEL_ID, shortName } from "./lib/contract";
import type { Places } from "./places";
import ViewBar, { type ViewMode } from "./ViewBar";
import styles from "./Browser.module.css";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function BackupsView(props: { panel: BackedUpPanel; backups: Backups; places: Places; mode: ViewMode; onMode: (mode: ViewMode) => void }) {
    let view: PaperFileViewRef | undefined;
    const [folder, setFolder] = createSignal("");
    const [selection, setSelection] = createSignal<string[]>([]);
    const [sort, setSort] = createSignal<PaperFileViewSort>({ key: "modified", dir: -1 });
    const folderName = (path: string) => props.panel.items.find((item) => item.folder === path)?.name ?? path;

    const go = (to: string, select: string[] = []) =>
        batch(() => {
            setFolder(to);
            setSelection(select);
        });
    createMemo(
        mapArray(
            () => ancestorPaths(folder()),
            (path) => createPlace({ open: () => true, title: () => folderName(path), onBack: () => go("", [path]) }),
        ),
    );

    const entries = (at: string): PaperFileViewEntry[] => {
        const files = props.panel.items
            .filter((item) => item.folder === at)
            .flatMap((item) => item.backups)
            .map(({ name, path, record }): PaperFileViewEntry => ({ name, path, kind: "file", size: record.size, modified: Date.parse(record.createdAt) }));
        if (at !== "") return files;
        const folders = props.panel.items
            .filter((item) => item.folder !== "")
            .map((item): PaperFileViewEntry => ({ name: item.name, path: item.folder, kind: "folder", count: item.backups.length, modified: Date.parse(item.backups[0]!.record.createdAt) }));
        return [...folders, ...files];
    };
    // what there is changed: the view lists it again, and leaves a folder with nothing left in it
    createEffect(
        on(
            () => props.panel.items.map((item) => [item.folder, item.name, ...item.backups.map(({ path }) => path)].join("\n")).join("\n\n"),
            () => {
                if (folder() !== "" && !props.panel.items.some((item) => item.folder === folder())) go("");
                void view?.reload();
            },
            { defer: true },
        ),
    );

    const at = (paths: readonly string[]) => props.backups.at(props.panel.panelId, paths);

    // ---------- what can be done with them ----------
    const [shown, setShown] = createSignal<KeptBackup | null>(null);
    const open = (entry: PaperFileViewEntry) => (entry.kind === "folder" ? go(entry.path) : setShown(at([entry.path])[0] ?? null));

    async function save(backup: KeptBackup) {
        const asked = props.backups.asked();
        if (!asked) return;
        const { calls } = driveOn(asked);
        const getting = showToast({ title: `Getting “${shortName(backup.name)}” ready`, icon: "hourglass_top" });
        try {
            const packed = await calls.packBackup({ backup: backupRef(backup, asked, asked) }).finally(() => dismissToast(getting));
            const result = await onComputer(asked).files.exportFile(packed.path, PANEL_ID, { suggestedName: backup.name });
            if (result.status === "exported") showToast({ title: `Saved “${shortName(backup.name)}”`, icon: "download", variant: "success" });
        } catch (err) {
            showError(`Couldn't save a copy of “${shortName(backup.name)}”`, err);
        }
    }

    // a backup goes back where it was made; one from before v0.5 doesn't say where, and only its own computer has it
    const madeOn = (backup: KeptBackup) => backup.record.computer?.id ?? (backup.location.kind === "computer" ? backup.location.id : props.backups.asked());
    const canRestore = (backup: KeptBackup) => backup.record.root === null;
    const [restoring, setRestoring] = createSignal<KeptBackup | null>(null);
    async function restore(backup: KeptBackup) {
        setRestoring(null);
        setShown(null);
        const asked = props.backups.asked();
        const on = madeOn(backup);
        const { target, id, computer } = backup.record;
        try {
            if (!asked || !on || !props.places.on().includes(on)) throw new Error(`${computer?.name ?? "The computer it was made on"} can't be reached. Its files are restored there, or you can save a copy.`);
            const going = showToast({ title: `Restoring “${shortName(backup.name)}”`, icon: "settings_backup_restore" });
            await onComputer(on)
                .backups.restore(props.panel.panelId, id, { ...(target === null ? {} : { target }), from: { ...(target === null ? {} : { target }), locationId: locationAsSeen(backup.location, asked, on) } })
                .finally(() => dismissToast(going));
            showToast({ title: `Restored “${shortName(backup.name)}”`, icon: "settings_backup_restore", variant: "success" });
        } catch (err) {
            showError(`Couldn't restore “${shortName(backup.name)}”`, err);
        }
    }

    const [removing, setRemoving] = createSignal<KeptBackup[]>([]);
    async function remove() {
        const gone = removing();
        setRemoving([]);
        setShown(null);
        const asked = props.backups.asked();
        if (!asked) return;
        // one after another: each is told of by name if it can't be removed
        for (const { record, location, name } of gone) {
            try {
                await onComputer(asked).backups.delete(record.panelId, record.id, { ...(record.target === null ? {} : { target: record.target }), locationId: location.id });
            } catch (err) {
                showError(`Couldn't remove “${shortName(name)}”`, err);
            }
        }
        setSelection([]);
        await props.backups.reload();
        view?.focus();
    }
    const askRemove = (chosen: KeptBackup[]) => chosen.length && setRemoving(chosen);

    const menu = useContextMenuState();
    const [menuPaths, setMenuPaths] = createSignal<string[]>([]);
    const menuOn = () => at(menuPaths());
    /** the one backup that was chosen: a folder that holds one is still a folder */
    const one = () => (menuPaths().length === 1 ? (menuOn().find(({ path }) => path === menuPaths()[0]) ?? null) : null);
    const menuTitle = () => {
        const folders = props.panel.items.filter((item) => item.folder !== "" && menuPaths().includes(item.folder));
        if (menuPaths().length === 1) return one()?.name ?? folders[0]?.name ?? "";
        return menuOn().length === 1 ? "1 backup" : `${menuOn().length} backups`;
    };

    // a removal in two counts: what it says stays while its window leaves
    const [removingShown, setRemovingShown] = createSignal<KeptBackup[]>([]);
    createEffect(on(removing, (asked) => asked.length > 0 && setRemovingShown(asked)));
    const [restoringShown, setRestoringShown] = createSignal<KeptBackup | null>(null);
    createEffect(on(restoring, (asked) => asked && setRestoringShown(asked)));
    const [lastShown, setLastShown] = createSignal<KeptBackup | null>(null);
    createEffect(on(shown, (details) => details && setLastShown(details)));

    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0} class={styles.app}>
            <ViewBar
                crumbs={["", ...ancestorPaths(folder())].map((path) => ({ path, label: path === "" ? props.panel.name : folderName(path) }))}
                onGo={(path) => path !== folder() && go(path, path === "" ? [folder()] : [])}
                mode={props.mode}
                onMode={props.onMode}
                sort={sort()}
                onSort={setSort}
            />
            <Show when={props.backups.unread().length > 0}>
                <PaperFlex padding="half" fullWidth>
                    <PaperQuote variant="warning" icon="cloud_off" title="Some backups can't be shown">
                        <For each={props.backups.unread()}>{({ why }) => <PaperText preset="body">{why}</PaperText>}</For>
                    </PaperQuote>
                </PaperFlex>
            </Show>
            <PaperFlex direction="column" flex minHeight={0}>
                <PaperFileView
                    aria-label={folder() === "" ? `${props.panel.name} backups` : folderName(folder())}
                    folder={folder()}
                    list={async (f) => entries(f)}
                    mode={props.mode}
                    selection={selection()}
                    onSelectionChange={setSelection}
                    onOpen={open}
                    onQuickLook={(entry) => entry.kind === "file" && open(entry)}
                    onDelete={(chosen) => askRemove(at(chosen.map(({ path }) => path)))}
                    draggable
                    source={props.panel.key}
                    onContextMenu={(e, entry) => {
                        if (!entry) return;
                        setMenuPaths(selection());
                        menu.openAtMouse(e);
                    }}
                    sort={sort()}
                    onSortChange={setSort}
                    empty={<PaperEmptyState icon="settings_backup_restore" title="No backups here" />}
                    ref={(v) => (view = v)}
                />
            </PaperFlex>

            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <PaperContextMenuHeader>{menuTitle()}</PaperContextMenuHeader>
                <Show when={one()}>
                    {(backup) => (
                        <>
                            <PaperContextMenuItem icon="info" keybind="Enter" onClick={() => setShown(backup())}>
                                Details
                            </PaperContextMenuItem>
                            <PaperContextMenuItem icon="download" onClick={() => void save(backup())}>
                                Save a Copy…
                            </PaperContextMenuItem>
                            <Show when={canRestore(backup())}>
                                <PaperContextMenuItem icon="settings_backup_restore" onClick={() => setRestoring(backup())}>
                                    Restore…
                                </PaperContextMenuItem>
                            </Show>
                        </>
                    )}
                </Show>
                <PaperContextMenuItem icon="delete" danger onClick={() => askRemove(menuOn())}>
                    Remove…
                </PaperContextMenuItem>
            </PaperContextMenu>

            <PaperModal
                open={shown() !== null}
                onClose={() => setShown(null)}
                title={lastShown()?.name ?? ""}
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => shown() && askRemove([shown()!])}>
                            Remove…
                        </PaperButton>
                        <PaperButton variant="outline" onClick={() => shown() && void save(shown()!)}>
                            <PaperIcon zeroHeight>download</PaperIcon>
                            Save a Copy…
                        </PaperButton>
                        <Show when={lastShown() && canRestore(lastShown()!)}>
                            <PaperButton variant="primary" onClick={() => shown() && setRestoring(shown())}>
                                Restore…
                            </PaperButton>
                        </Show>
                    </>
                }
            >
                <Show when={lastShown()}>
                    {(backup) => (
                        <PaperKeyValueList>
                            <PaperKeyValue label="Made">{when(backup().record.createdAt)}</PaperKeyValue>
                            <Show when={backup().record.label}>{(label) => <PaperKeyValue label="Note">{label()}</PaperKeyValue>}</Show>
                            <PaperKeyValue label="Size">{formatBytes(backup().record.size)}</PaperKeyValue>
                            <PaperKeyValue label="Kept in">{backup().location.label}</PaperKeyValue>
                            <Show when={backup().record.computer}>{(computer) => <PaperKeyValue label="Made on">{computer().name}</PaperKeyValue>}</Show>
                        </PaperKeyValueList>
                    )}
                </Show>
            </PaperModal>

            <PaperModal
                open={restoring() !== null}
                onClose={() => setRestoring(null)}
                title="Restore this backup?"
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setRestoring(null)}>
                            Cancel
                        </PaperButton>
                        <PaperButton variant="danger" onClick={() => restoring() && void restore(restoring()!)}>
                            Restore
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">
                    {`${props.panel.name} goes back to how “${restoringShown()?.name ?? ""}” has it. What changed since is lost, unless another backup has it.`}
                </PaperText>
            </PaperModal>

            <PaperModal
                open={removing().length > 0}
                onClose={() => setRemoving([])}
                title={removingShown().length === 1 ? "Remove this backup?" : `Remove ${removingShown().length} backups?`}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setRemoving([])}>
                            Cancel
                        </PaperButton>
                        <PaperButton variant="danger" autofocus onClick={() => void remove()}>
                            Remove
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">
                    {removingShown().length === 1 ? `“${removingShown()[0].name}” is removed from ${removingShown()[0].location.label} for good. This can't be undone.` : "They are removed from where they are kept for good. This can't be undone."}
                </PaperText>
            </PaperModal>
        </PaperFlex>
    );
}
