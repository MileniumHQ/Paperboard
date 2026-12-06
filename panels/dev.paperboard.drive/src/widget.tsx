// Drive's Home widgets: how full this computer's disks are, the files opened
// or added here lately, the starred ones, and a tile to drop files on. Each
// reads the Drive service of the computer it is placed for, and opens Drive
// when pressed.
import { render } from "solid-js/web";
import { createMemo, createSignal, Index, onCleanup, Match, Show, Switch, type JSX } from "solid-js";
import {
    PaperButton,
    PaperProvider,
    PaperWidget,
    PaperWidgetMessage,
    PaperWidgetRows,
    PaperWidgetStat,
    createRead,
    formatBytes,
    type PaperRole,
    type PaperWidgetRow,
} from "@mileniumhq/paperui";
import { defineWidgets, errorMessage, serviceClient, type ServiceClient, type WidgetContext } from "@mileniumhq/paperapi";
import "@mileniumhq/paperui/style.css";
import "./widget.css";
import styles from "./Widget.module.css";
import { driveContract, OWN_PLACE } from "./lib/contract";
import { createFiles } from "./lib/files";
import { createUploads } from "./lib/uploads";
import { diskSpace, fullness, whenLabel, type DiskSpace } from "./lib/widgetFigures";

type Drive = ServiceClient<typeof driveContract>;

/** How long the drop tile says what it added. */
const ADDED_SHOWN_MS = 6000;

const FULLNESS_ROLE: Record<ReturnType<typeof fullness>, PaperRole> = { ok: "success", filling: "warning", full: "danger" };

/** The tile's size in cells, as Home changes it. */
function createSize(widget: WidgetContext) {
    const [size, setSize] = createSignal(widget.size());
    onCleanup(widget.onResize(setSize));
    return size;
}

/** A widget whose service isn't answering, or hasn't yet: the same header, a message in the body. */
function Notice(props: { title: string; icon: string; message: string; why?: string | null; retry?: () => void }) {
    return (
        <PaperWidget title={props.title} icon={props.icon}>
            <PaperWidgetMessage title={props.message} tone={props.why ? "danger" : undefined} description={props.why ?? undefined} hint={props.why ?? undefined}>
                <Show when={props.why && props.retry}>
                    <PaperButton size="tiny" onClick={() => props.retry?.()}>
                        Retry
                    </PaperButton>
                </Show>
            </PaperWidgetMessage>
        </PaperWidget>
    );
}

function Storage(props: { widget: WidgetContext; drive: Drive }) {
    const read = createRead(() => props.drive.state.refresh(), {
        follow: (land) => props.drive.state.subscribe((_, patch) => land((prev) => prev && { ...prev, ...patch })),
    });
    const disks = createMemo(() => diskSpace(read.value()?.places ?? []));
    const size = createSize(props.widget);
    const open = () => props.widget.openPanel();
    // read through `disk`, so a new reading updates the stat rather than drawing it again
    const stat = (disk: () => DiskSpace, named: boolean) => (
        <PaperWidgetStat
            value={`${formatBytes(disk().free)} free`}
            caption={named ? `${disk().name} · of ${formatBytes(disk().total)}` : `of ${formatBytes(disk().total)}`}
            meter={{ value: disk().total - disk().free, max: disk().total, variant: FULLNESS_ROLE[fullness(disk())] }}
        />
    );
    return (
        <Switch>
            <Match when={!read.loading() && read.error()}>
                <Notice title="Storage" icon="hard_drive" message="Drive isn't answering" why={read.error()} retry={() => void read.reload()} />
            </Match>
            <Match when={!read.value() || disks().length === 0}>
                <Notice title="Storage" icon="hard_drive" message="Loading…" />
            </Match>
            <Match when={disks().length === 1 && disks()[0]}>
                {(disk) => (
                    <PaperWidget title="Storage" icon="hard_drive" onPress={open} pressLabel="Open Drive">
                        {stat(disk, false)}
                    </PaperWidget>
                )}
            </Match>
            {/* a tall tile has room for a meter per disk, two of them */}
            <Match when={disks().length === 2 && size().h >= 2}>
                <PaperWidget title="Storage" icon="hard_drive" detail="2 disks" onPress={open} pressLabel="Open Drive">
                    <Index each={disks()}>{(disk) => stat(disk, true)}</Index>
                </PaperWidget>
            </Match>
            <Match when={disks().length > 1}>
                <PaperWidget title="Storage" icon="hard_drive" detail={`${disks().length} disks`} onPress={open} pressLabel="Open Drive">
                    <PaperWidgetRows
                        rows={disks().map(
                            (disk): PaperWidgetRow => ({ id: disk.id, label: disk.name, detail: `${formatBytes(disk.free)} free`, tone: FULLNESS_ROLE[fullness(disk)] }),
                        )}
                    />
                </PaperWidget>
            </Match>
        </Switch>
    );
}

/** Recent files and Starred: a list the service answers, read again whenever it says it changed. */
function FileList(props: {
    widget: WidgetContext;
    drive: Drive;
    title: string;
    icon: string;
    read: () => Promise<PaperWidgetRow[]>;
    follow: (changed: () => void) => (() => void)[];
    empty: string;
    emptyHint: string;
}) {
    const read = createRead(props.read, {
        changed: (reload) => {
            const off = [...props.follow(reload), props.drive.onChanged(reload)];
            return () => off.forEach((stop) => stop());
        },
    });
    const rows = () => read.value() ?? [];
    return (
        <Switch>
            <Match when={!read.loading() && read.error()}>
                <Notice title={props.title} icon={props.icon} message="Drive isn't answering" why={read.error()} retry={() => void read.reload()} />
            </Match>
            <Match when={!read.value()}>
                <Notice title={props.title} icon={props.icon} message="Loading…" />
            </Match>
            <Match when={rows().length === 0}>
                <PaperWidget title={props.title} icon={props.icon} onPress={() => props.widget.openPanel()} pressLabel="Open Drive">
                    <PaperWidgetMessage title={props.empty} description={props.emptyHint} />
                </PaperWidget>
            </Match>
            <Match when={rows().length > 0}>
                <PaperWidget title={props.title} icon={props.icon} onPress={() => props.widget.openPanel()} pressLabel="Open Drive">
                    <PaperWidgetRows rows={rows()} />
                </PaperWidget>
            </Match>
        </Switch>
    );
}

function RecentFiles(props: { widget: WidgetContext; drive: Drive }) {
    return (
        <FileList
            {...props}
            title="Recent files"
            icon="schedule"
            empty="No recent files"
            emptyHint="Files you open or add show here."
            read={async () => {
                const now = Date.now();
                return (await props.drive.calls.recents()).map(({ place, at, entry }) => ({ id: `${place}//${entry.path}`, label: entry.name, detail: whenLabel(at, now) }));
            }}
            follow={(changed) => [props.drive.events.recentsChanged(changed), props.drive.events.changed(changed)]}
        />
    );
}

function Starred(props: { widget: WidgetContext; drive: Drive }) {
    return (
        <FileList
            {...props}
            title="Starred"
            icon="star"
            empty="Nothing starred"
            emptyHint="Star files and folders in Drive to keep them here."
            read={async () => {
                return (await props.drive.calls.starred()).map(({ place, entry }) => ({
                    id: `${place}//${entry.path}`,
                    label: entry.name,
                    detail: entry.kind === "folder" ? "Folder" : formatBytes(entry.size),
                }));
            }}
            follow={(changed) => [props.drive.events.starredChanged(changed), props.drive.events.changed(changed)]}
        />
    );
}

/** Files dropped on the tile, or chosen from it, go to the top of Drive's own folder. */
function QuickDrop(props: { widget: WidgetContext; drive: Drive }) {
    const files = createFiles(props.drive.calls, OWN_PLACE);
    const [over, setOver] = createSignal(false);
    // a single cell has no room for a header: the tile says it all
    const small = () => cells().w === 1;
    const cells = createSize(props.widget);
    const [added, setAdded] = createSignal(0);
    const [failure, setFailure] = createSignal<{ name: string; why: string } | null>(null);
    // "Added 3 files" stays a moment, then the tile asks for files again
    let settle: ReturnType<typeof setTimeout> | undefined;
    const uploads = createUploads(files, {
        landed: () => setAdded((n) => n + 1),
        failed: (name, err) => setFailure({ name, why: errorMessage(err) }),
        finished: () => {
            clearTimeout(settle);
            settle = setTimeout(() => setAdded(0), ADDED_SHOWN_MS);
        },
    });
    onCleanup(() => {
        uploads.cancel();
        clearTimeout(settle);
    });
    const sending = () => uploads.jobs().length > 0;
    const sent = () => uploads.jobs().reduce((sum, job) => sum + job.sent, 0);
    const size = () => uploads.jobs().reduce((sum, job) => sum + job.size, 0);

    const add = (list: FileList | null | undefined) => {
        const chosen = list ? Array.from(list) : [];
        if (chosen.length === 0) return;
        if (!sending()) {
            clearTimeout(settle);
            setAdded(0);
            setFailure(null);
        }
        uploads.add(chosen.map((file) => ({ file, folder: "" })));
    };
    let input: HTMLInputElement | undefined;
    const holdsFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes("Files"));
    const dropProps: JSX.HTMLAttributes<HTMLDivElement> = {
        onDragEnter: (event) => {
            if (!holdsFiles(event)) return;
            event.preventDefault();
            setOver(true);
        },
        onDragOver: (event) => {
            if (!holdsFiles(event)) return;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        },
        onDragLeave: (event) => {
            if (event.relatedTarget === null || !(event.currentTarget as Node).contains(event.relatedTarget as Node)) setOver(false);
        },
        onDrop: (event) => {
            if (!holdsFiles(event)) return;
            event.preventDefault();
            setOver(false);
            add(event.dataTransfer?.files);
        },
    };
    const plural = (n: number) => (n === 1 ? "1 file" : `${n} files`);

    return (
        <div class={styles.drop} data-over={over() ? "" : undefined} {...dropProps}>
            <input
                ref={input}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                    add(event.currentTarget.files);
                    event.currentTarget.value = "";
                }}
            />
            <PaperWidget title={small() ? undefined : "Drop files"} icon={small() ? undefined : "upload"} onPress={() => input?.click()} pressLabel="Choose files to add to Drive">
                <Switch>
                    <Match when={over()}>
                        <PaperWidgetMessage title="Let go to add" />
                    </Match>
                    <Match when={sending()}>
                        <PaperWidgetStat
                            value={size() > 0 ? `${Math.floor((sent() / size()) * 100)}%` : "0%"}
                            caption={`Adding ${plural(uploads.jobs().length)}`}
                            meter={{ value: sent(), max: Math.max(size(), 1) }}
                            aria-live="polite"
                        />
                    </Match>
                    <Match when={failure()}>
                        {(failed) => <PaperWidgetMessage title={`“${failed().name}” wasn't added`} tone="danger" description={failed().why} hint={failed().why} />}
                    </Match>
                    <Match when={added() > 0}>
                        <PaperWidgetStat value={`Added ${plural(added())}`} caption="Into Drive" tone="success" aria-live="polite" />
                    </Match>
                    <Match when={true}>
                        <PaperWidgetMessage title={small() ? "Drop files" : "Into Drive"} description={small() ? "Into Drive" : "Or press to choose them"} />
                    </Match>
                </Switch>
            </PaperWidget>
        </div>
    );
}

const mount = (Widget: (props: { widget: WidgetContext; drive: Drive }) => JSX.Element) => (root: HTMLElement, widget: WidgetContext) =>
    render(() => {
        // each placed tile mirrors the service's state for as long as it is shown
        const drive = serviceClient(driveContract);
        onCleanup(() => drive.state.dispose());
        return (
            <PaperProvider fullWidth fullHeight>
                <Widget widget={widget} drive={drive} />
            </PaperProvider>
        );
    }, root);

defineWidgets({
    storage: mount(Storage),
    recents: mount(RecentFiles),
    starred: mount(Starred),
    drop: mount(QuickDrop),
});
