// A folder as it was: a timeline of its backups beside its files as each has
// them, marked where they differ from now. What's chosen can be looked at,
// put back, or put beside what's there.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js";
import { createBlobUrlCache, errorMessage, onComputer, readInPieces, type BackupRecord } from "@mileniumhq/paperapi";
import {
    ancestorPaths,
    createPaperCompact,
    createRead,
    formatBytes,
    PaperButton,
    PaperEmptyState,
    PaperError,
    PaperFileView,
    paperFileViewDate,
    PaperFlex,
    PaperList,
    PaperListItem,
    PaperLoader,
    PaperModal,
    PaperQuote,
    PaperText,
    previewMediaType,
    showToast,
    type PaperFileViewEntry,
    type PaperFileViewRef,
    type PaperFileViewSort,
} from "@mileniumhq/paperui";
import { driveOn } from "./client";
import type { Drops } from "./drops";
import { t } from "./lang";
import { baseOf, joinPath, outermost, PANEL_ID, parentOf, type DriveEntry, type Version } from "./lib/contract";
import type { PlacedPlace, PlacedProtected, Places } from "./places";
import { createPreview, type Reads } from "./preview";
import type { ViewMode } from "./ViewBar";
import ViewBar from "./ViewBar";
import styles from "./Browser.module.css";

export interface VersionsOf {
    place: PlacedPlace;
    folder: string;
    /** one of the folder's files, to begin with it chosen */
    path?: string;
}

interface Kept {
    key: string;
    record: BackupRecord;
    version: Version;
    where: string;
}

// two disks may round when a file changed differently
const SAME_MS = 2_000;

export interface VersionsWindowProps {
    of: VersionsOf | null;
    places: Places;
    drops: Drops;
    mode: ViewMode;
    onMode: (mode: ViewMode) => void;
    onClose: () => void;
}

export default function VersionsWindow(props: VersionsWindowProps) {
    // what it shows stays while it leaves
    const of = createMemo<VersionsOf | null>((last) => props.of ?? last, null);
    const protecting = () => (of() ? props.places.protecting(of()!.place.key, of()!.folder) : undefined);
    const title = () => {
        const one = of();
        return one ? t("versions.title", { name: one.folder === "" ? one.place.title : baseOf(one.folder) }) : "";
    };
    return (
        <PaperModal open={props.of !== null} onClose={props.onClose} title={title()} size="full" noPadding>
            <PaperFlex direction="column" fullWidth class={styles.window}>
                <Show when={props.of && protecting()?.id} fallback={<Show when={props.of}><PaperEmptyState icon="history" title={t("versions.none")} description={t("versions.noneNote")} /></Show>} keyed>
                    {(_id) => <Versions {...props} of={of()!} folder={protecting()!} />}
                </Show>
            </PaperFlex>
        </PaperModal>
    );
}

function Versions(props: Omit<VersionsWindowProps, "of"> & { of: VersionsOf; folder: PlacedProtected }) {
    let view: PaperFileViewRef | undefined;
    const compact = createPaperCompact();
    // it is made for one protected folder, opened from one folder: read once
    const { computer, id: target } = untrack(() => props.folder);
    const { calls } = driveOn(computer);
    /** a folder of the place, as the backups name it, and the other way */
    const inBackup = (path: string) => (props.folder.path === "" ? path : path.slice(props.folder.path.length + 1));
    const inPlace = (path: string) => (props.folder.path === "" ? path : path === "" ? props.folder.path : joinPath(props.folder.path, path));

    const read = createRead(
        async () => {
            const locations = await onComputer(computer).backups.everywhere(PANEL_ID);
            const kept = locations.flatMap(({ location, backups }) =>
                backups
                    .filter((record) => record.target === target)
                    .map((record): Kept => ({ key: `${location.id}:${record.id}`, record, where: location.label, version: { target, backupId: record.id, locationId: location.id } })),
            );
            return {
                kept: kept.sort((a, b) => (a.record.createdAt < b.record.createdAt ? 1 : -1)),
                unread: locations.flatMap(({ location, error }) => (error === null ? [] : [location.label])),
            };
        },
        { changed: (reload) => onComputer(computer).backups.onChanged(PANEL_ID, reload), key: "key" },
    );
    const kept = () => read.value()?.kept ?? [];
    /** the locations that couldn't be read, if any */
    const unread = () => read.value()?.unread.join(", ");
    const [chosenKey, setChosenKey] = createSignal<string | null>(null);
    const chosen = createMemo(() => kept().find(({ key }) => key === chosenKey()) ?? kept()[0] ?? null);
    // a backup made meanwhile doesn't take the place of the one looked at
    createEffect(on(() => kept()[0]?.key, (newest) => void (chosenKey() === null && newest !== undefined && setChosenKey(newest))));

    const [folder, setFolder] = createSignal(untrack(() => inBackup(props.of.folder)));
    const [selection, setSelection] = createSignal<string[]>(untrack(() => (props.of.path === undefined ? [] : [inBackup(props.of.path)])));
    const [sort, setSort] = createSignal<PaperFileViewSort>({ key: "name", dir: 1 });
    createEffect(
        on(
            () => chosen()?.key,
            () => {
                if (look.entry()) look.close();
            },
            { defer: true },
        ),
    );

    /** why what there is now couldn't be compared with */
    const [uncompared, setUncompared] = createSignal<string | null>(null);
    createEffect(on([folder, () => chosen()?.key], () => setUncompared(null), { defer: true }));
    async function list(at: string): Promise<PaperFileViewEntry[]> {
        const one = chosen();
        if (!one) return [];
        const [{ entries }, now] = await Promise.all([
            onComputer(computer).backups.contents(PANEL_ID, one.record.id, at, { target, locationId: one.version.locationId }),
            calls.listIfThere({ place: props.folder.place, folder: inPlace(at) }).then(
                (found) => ({ entries: found ?? [], why: null }),
                // what can't be compared with now still shows as it was, and why it can't is said
                (err: unknown) => ({ entries: null, why: errorMessage(err) }),
            ),
        ]);
        // a late answer, or one of a folder opened in place, isn't about what is looked at
        if (at === folder() && one.key === chosen()?.key) setUncompared(now.why);
        const there = now.entries && new Map(now.entries.map((entry) => [entry.name, entry]));
        return entries.map((entry): PaperFileViewEntry => {
            const same = there?.get(entry.name);
            const badge: PaperFileViewEntry["badge"] = !there
                ? undefined
                : same === undefined || same.kind !== entry.kind
                  ? { icon: "delete", label: t("versions.deletedSince"), tone: "danger" }
                  : entry.kind === "file" && (same.size !== entry.size || Math.abs(same.modified - (entry.modified ?? 0)) > SAME_MS)
                    ? { icon: "edit", label: t("versions.changedSince"), tone: "warning" }
                    : undefined;
            return { name: entry.name, path: joinPath(at, entry.name), kind: entry.kind, size: entry.size ?? 0, modified: entry.modified ?? undefined, badge };
        });
    }

    // ---------- looking at a file as it was ----------
    const urls = createBlobUrlCache({ files: 24, bytes: 128 * 1024 * 1024 });
    onCleanup(() => urls.clear());
    const readsOf = (one: Kept): Reads => ({
        hold(entry, signal) {
            const key = `${one.key}|${entry.path}`;
            const release = urls.hold(key);
            signal?.addEventListener("abort", release, { once: true });
            const get = async () => {
                const { path } = await calls.oldFile({ version: one.version, path: entry.path });
                return readInPieces({ name: entry.name, type: previewMediaType(entry.name), piece: (offset) => calls.readPacked({ path, offset }) });
            };
            return { url: urls.get(key, get, entry.size), release };
        },
    });
    const look = createPreview({ step: (delta) => view?.step(delta), closed: () => view?.focus() });
    const preview = (entry: PaperFileViewEntry) => {
        const one = chosen();
        if (one) look.open(entry as DriveEntry, readsOf(one));
    };
    createEffect(
        on(selection, (paths) => {
            const entry = paths.length === 1 ? view?.entry(paths[0]) : undefined;
            if (look.entry() && entry?.kind === "file" && entry.path !== look.entry()!.path) preview(entry);
        }),
    );

    // ---------- putting back ----------
    // what is chosen may not have been there in the backup looked at now
    const restoring = () => (selection().length > 0 ? outermost(selection().filter((path) => view?.entry(path))) : (view?.entries() ?? []).filter((entry) => parentOf(entry.path) === folder()).map(({ path }) => path));
    const restore = (exists: "both" | "replace") => {
        const one = chosen();
        const paths = restoring();
        if (!one || paths.length === 0) return void showToast({ title: t("versions.nothingToRestore") });
        // folders open in place, so what is chosen can be in several
        for (const at of new Set(paths.map(parentOf))) void props.drops.restore(props.of.place, inPlace(at), one.version, paths.filter((path) => parentOf(path) === at), exists);
        props.onClose();
    };
    const time = (record: BackupRecord) => {
        const at = Date.parse(record.createdAt);
        const said = paperFileViewDate(at);
        return said.includes(" at ") ? said : t("versions.dateAt", { date: said, time: new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) });
    };
    // where each is says something once there's more than one place
    const manyPlaces = createMemo(() => new Set(kept().map(({ where }) => where)).size > 1);
    const note = (one: Kept) =>
        [one.record.label === null ? t("versions.byHand") : undefined, manyPlaces() ? one.where : undefined, one.record.added === 0 ? t("versions.nothingNew") : t("versions.added", { size: formatBytes(one.record.added) })].filter(Boolean).join(" · ");
    const crumbs = () => ["", ...ancestorPaths(folder())].map((path) => ({ path, label: path === "" ? (props.folder.path === "" ? props.of.place.title : baseOf(props.folder.path)) : baseOf(path) }));

    return (
        <Show
            when={kept().length > 0}
            fallback={
                <PaperFlex fullWidth fullHeight align="center" justify="center" padding="double">
                    <Show when={!read.error()} fallback={<PaperError fill title={t("versions.readFailed")} error={read.error()!} action={{ label: t("common.tryAgain"), onClick: () => void read.reload() }} />}>
                        <Show when={!read.loading()} fallback={<PaperLoader loaderStatus="indeterminate" label={t("versions.reading")} />}>
                            <Show when={unread()} fallback={<PaperEmptyState icon="history" title={t("versions.noBackups")} description={t("versions.noBackupsNote")} />}>
                                {(where) => <PaperEmptyState icon="cloud_off" title={t("versions.unreadable")} description={t("versions.unreadableWhere", { where: where() })} />}
                            </Show>
                        </Show>
                    </Show>
                </PaperFlex>
            }
        >
            <PaperFlex direction={compact() ? "column-reverse" : "row"} fullWidth fullHeight minHeight={0}>
                <PaperFlex direction="column" flex minHeight={0} minWidth={0} class={styles.app}>
                    <ViewBar crumbs={crumbs()} inWindow onGo={(to) => (setFolder(to), setSelection([]))} mode={props.mode} onMode={props.onMode} sort={sort()} onSort={setSort}>
                        <PaperButton size="small" variant="text" onClick={() => restore("both")}>
                            {t("versions.restoreCopy")}
                        </PaperButton>
                        <PaperButton size="small" variant="primary" onClick={() => restore("replace")}>
                            {selection().length === 0 ? t("versions.restoreAll") : t("backups.restore")}
                        </PaperButton>
                    </ViewBar>
                    <Show when={uncompared()}>
                        {(why) => (
                            <PaperFlex padding="half" fullWidth>
                                <PaperError title={t("versions.uncompared")} error={why()} />
                            </PaperFlex>
                        )}
                    </Show>
                    <PaperFlex direction="column" flex minHeight={0}>
                        {/* each backup is its own view: what another had never stands in for it */}
                        <Show when={chosen()?.key} keyed>
                            {(_key) => (
                                <PaperFileView
                                    aria-label={chosen() ? t("versions.asOf", { time: time(chosen()!.record) }) : t("versions.label")}
                                    folder={folder()}
                                    list={list}
                                    mode={props.mode}
                                    selection={selection()}
                                    onSelectionChange={setSelection}
                                    onOpen={(entry) => (entry.kind === "folder" ? (setFolder(entry.path), setSelection([])) : preview(entry))}
                                    onQuickLook={(entry) => (look.entry() ? look.close() : entry.kind === "file" && preview(entry))}
                                    sort={sort()}
                                    onSortChange={setSort}
                                    empty={<PaperEmptyState icon="history" title={t("versions.nothingThen")} />}
                                    ref={(v) => (view = v)}
                                />
                            )}
                        </Show>
                    </PaperFlex>
                    <look.Modal />
                </PaperFlex>
                <PaperFlex direction="column" minHeight={0} class={styles.timeline} classList={{ [styles.over]: compact() }}>
                    <Show when={unread()}>
                        <PaperFlex padding="half">
                            <PaperQuote variant="warning" icon="cloud_off" title={t("backups.failed")}>
                                <PaperText preset="body">{t("versions.unreadableWhere", { where: unread()! })}</PaperText>
                            </PaperQuote>
                        </PaperFlex>
                    </Show>
                    <PaperList name="versions" fullWidth borderless scrollable="y" aria-label={t("sidebar.backups")} value={chosen()?.key}
 onValueChange={(key) => setChosenKey(String(key))}>
                        <For each={kept()}>
                            {(one) => (
                                <PaperListItem value={one.key} icon="history" description={note(one)}>
                                    {time(one.record)}
                                </PaperListItem>
                            )}
                        </For>
                    </PaperList>
                </PaperFlex>
            </PaperFlex>
        </Show>
    );
}
