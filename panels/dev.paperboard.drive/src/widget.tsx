// Drive's Home widgets: how full this computer's disks are, the files opened
// or added here lately, the starred ones, and a tile to drop files on. Each
// list reads the Drive service of the computer it is placed for; each tile
// opens Drive when pressed.
import { render } from "solid-js/web";
import { batch, createMemo, createSignal, Index, onCleanup, Match, Show, Switch, type JSX } from "solid-js";
import {
    PaperButton,
    PaperIcon,
    PaperProvider,
    PaperWidget,
    PaperWidgetMessage,
    PaperWidgetRows,
    PaperWidgetStat,
    createRead,
    formatBytes,
    paperFileViewPicked,
    readPaperFileViewDrop,
    type PaperFileViewFiles,
    type PaperRole,
    type PaperWidgetRow,
} from "@mileniumhq/paperui";
import { defineWidgets, errorMessage, serviceClient, type ServiceClient, type WidgetContext } from "@mileniumhq/paperapi";
import "@mileniumhq/paperui/style.css";
import "./widget.css";
import styles from "./Widget.module.css";
import { driveContract } from "./lib/contract";
import { createDropOffers } from "./lib/dropHandoff";
import { diskSpace, fullness, whenLabel, type DiskSpace } from "./lib/widgetFigures";

type Drive = ServiceClient<typeof driveContract>;

/** How long the Drop files tile waits for Drive to take what was dropped. */
const TAKE_WAIT_MS = 15_000;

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

/**
 * Files dropped on the tile, or chosen from it, go to Drive, which opens and
 * asks where they go (AddFiles). The tile holds them until Drive has them.
 */
function DropFiles(props: { widget: WidgetContext }) {
    const [over, setOver] = createSignal(false);
    const [opening, setOpening] = createSignal(false);
    const [failure, setFailure] = createSignal<{ title: string; why: string } | null>(null);
    // Drive that doesn't take them in this long didn't open
    let late: ReturnType<typeof setTimeout> | undefined;
    const offers = createDropOffers(() => {
        clearTimeout(late);
        setOpening(false);
    });
    onCleanup(() => {
        clearTimeout(late);
        offers.dispose();
    });

    const send = (files: PaperFileViewFiles) => {
        if (files.files.length === 0 && files.folders.length === 0) return;
        batch(() => {
            setFailure(null);
            setOpening(true);
        });
        offers.offer(files);
        props.widget.openPanel();
        clearTimeout(late);
        late = setTimeout(() => {
            if (!offers.waiting()) return;
            batch(() => {
                setOpening(false);
                setFailure({ title: "Drive didn't open", why: "Open Drive, then drop them again." });
            });
        }, TAKE_WAIT_MS);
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
            if (!holdsFiles(event) || !event.dataTransfer) return;
            event.preventDefault();
            setOver(false);
            // what a drop is of can only be read while it is handled
            readPaperFileViewDrop(event.dataTransfer)?.then(send, (err: unknown) => setFailure({ title: "Couldn't read them", why: errorMessage(err) }));
        },
    };

    const face = () => {
        const failed = failure();
        if (failed) return { icon: "error", label: failed.title, hint: failed.why };
        if (over()) return { icon: "download", label: "Let go", hint: "Then choose where" };
        if (opening()) return { icon: "folder_open", label: "Opening Drive", hint: "To choose where they go" };
        return { icon: "upload", label: "Drop files", hint: "Or press to choose them" };
    };

    return (
        <div class={styles.drop} {...dropProps}>
            <input
                ref={input}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                    send(paperFileViewPicked(event.currentTarget.files ?? []));
                    event.currentTarget.value = "";
                }}
            />
            <PaperWidget onPress={() => input?.click()} pressLabel="Add files to Drive">
                <div class={styles.zone} data-over={over() ? "" : undefined} data-failed={failure() ? "" : undefined} title={face().hint}>
                    <PaperIcon class={styles.icon} aria-hidden="true">
                        {face().icon}
                    </PaperIcon>
                    <span class={styles.words} aria-live="polite">
                        <span class={styles.label}>{face().label}</span>
                        <span class={styles.hint}>{face().hint}</span>
                    </span>
                </div>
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
    // it holds files for Drive's page, and asks its service nothing
    drop: (root, widget) =>
        render(
            () => (
                <PaperProvider fullWidth fullHeight>
                    <DropFiles widget={widget} />
                </PaperProvider>
            ),
            root,
        ),
});
