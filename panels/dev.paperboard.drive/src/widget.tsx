// Drive's Home widgets: how full the disks of every computer are, the files
// opened or added lately, the starred ones, and a tile to drop files on.
// Drive is one Drive across the computers, so each widget is too: nothing
// asks which computer. Each tile opens Drive when pressed.
import { render } from "solid-js/web";
import { batch, createEffect, createMemo, createSignal, Index, on, onCleanup, Match, Show, Switch, type JSX } from "solid-js";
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
import {
    defineWidgets,
    errorMessage,
    everywhere,
    onComputer,
    type PanelComputer,
    type ServiceClient,
    type StateOf,
    type WidgetContext,
} from "@mileniumhq/paperapi";
import "@mileniumhq/paperui/style.css";
import "./widget.css";
import styles from "./Widget.module.css";
import { t } from "./lang";
import { driveContract } from "./lib/contract";
import { diskSpace, fullness, whenLabel, type DiskSpace } from "./lib/widgetFigures";

type DriveComputer = PanelComputer<StateOf<typeof driveContract>>;

/** Drive on every computer, as one tile sees it. */
interface Drives {
    /** the computers that have Drive, by name: the same wherever Home is opened */
    computers: () => readonly DriveComputer[];
    /** the ones that can be asked now */
    connected: () => readonly DriveComputer[];
    /** why none can be asked, once none is connected or still connecting; null otherwise */
    unreachable: () => string | null;
    /** the service on one of them */
    on: (id: string) => ServiceClient<typeof driveContract>;
}

function createDrives(): Drives {
    const all = everywhere(driveContract);
    // Home is the same on every computer, so the tile doesn't put the one it
    // is opened on first, or keep it when it doesn't have Drive or doesn't run it
    const shown = (list: readonly DriveComputer[]) =>
        list
            .filter(({ status }) => status !== "missing" && status !== "disabled")
            .toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const [computers, setComputers] = createSignal<readonly DriveComputer[]>(shown(all.computers()));
    const stop = all.subscribe((next) => setComputers(shown(next)));
    const clients = new Map<string, ServiceClient<typeof driveContract>>();
    onCleanup(() => {
        stop();
        for (const client of clients.values()) client.state.dispose();
        all.dispose();
    });
    const connected = createMemo(() => computers().filter(({ status }) => status === "connected"));
    return {
        computers,
        connected,
        unreachable: createMemo(() => {
            const list = computers();
            if (list.length === 0 || list.some(({ status }) => status === "connected" || status === "connecting")) return null;
            const first = list[0]!;
            return first.error ?? t("widget.unreachable", { computer: first.name });
        }),
        on: (id) => {
            let client = clients.get(id);
            if (!client) clients.set(id, (client = onComputer(id).service(driveContract)));
            return client;
        },
    };
}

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
                        {t("widget.retry")}
                    </PaperButton>
                </Show>
            </PaperWidgetMessage>
        </PaperWidget>
    );
}

function Storage(props: { widget: WidgetContext; drives: Drives }) {
    // each computer's places, as one list: a disk is known by its computer and its volume
    const disks = createMemo(() => {
        const several = props.drives.computers().length > 1;
        return diskSpace(
            props.drives.connected().flatMap(({ id, name, state }) =>
                (state?.places ?? []).map((place) => ({
                    ...place,
                    id: `${id}/${place.id}`,
                    volume: place.volume === undefined ? undefined : `${id}/${place.volume}`,
                    // each computer's own drive goes by the computer's name, as in Drive
                    name: place.kind === "own" && several ? name : place.name,
                })),
            ),
        );
    });
    const size = createSize(props.widget);
    const open = () => props.widget.openPanel();
    // read through `disk`, so a new reading updates the stat rather than drawing it again
    const stat = (disk: () => DiskSpace, named: boolean) => (
        <PaperWidgetStat
            value={t("sidebar.free", { size: formatBytes(disk().free) })}
            caption={named ? t("widget.ofTotalNamed", { name: disk().name, total: formatBytes(disk().total) }) : t("widget.ofTotal", { total: formatBytes(disk().total) })}
            meter={{ value: disk().total - disk().free, max: disk().total, variant: FULLNESS_ROLE[fullness(disk())] }}
        />
    );
    return (
        <Switch>
            <Match when={props.drives.unreachable()}>
                {(why) => <Notice title={t("widget.storage")} icon="hard_drive" message={t("widget.notAnswering")} why={why()} />}
            </Match>
            <Match when={disks().length === 0}>
                <Notice title={t("widget.storage")} icon="hard_drive" message={t("widget.loading")} />
            </Match>
            <Match when={disks().length === 1 && disks()[0]}>
                {(disk) => (
                    <PaperWidget title={t("widget.storage")} icon="hard_drive" onPress={open} pressLabel={t("widget.open")}>
                        {stat(disk, false)}
                    </PaperWidget>
                )}
            </Match>
            {/* a tall tile has room for a meter per disk, two of them */}
            <Match when={disks().length === 2 && size().h >= 2}>
                <PaperWidget title={t("widget.storage")} icon="hard_drive" detail={t("widget.disks", { count: 2 })} onPress={open} pressLabel={t("widget.open")}>
                    <Index each={disks()}>{(disk) => stat(disk, true)}</Index>
                </PaperWidget>
            </Match>
            <Match when={disks().length > 1}>
                <PaperWidget title={t("widget.storage")} icon="hard_drive" detail={t("widget.disks", { count: disks().length })} onPress={open} pressLabel={t("widget.open")}>
                    <PaperWidgetRows
                        rows={disks().map(
                            (disk): PaperWidgetRow => ({ id: disk.id, label: disk.name, detail: t("sidebar.free", { size: formatBytes(disk.free) }), tone: FULLNESS_ROLE[fullness(disk)] }),
                        )}
                    />
                </PaperWidget>
            </Match>
        </Switch>
    );
}

/**
 * Recent files and Starred: what every connected computer's Drive answers,
 * as one list, read again whenever one says it changed. A computer that
 * can't answer leaves its rows out; when none can, the tile says why.
 */
function FileList<T>(props: {
    widget: WidgetContext;
    drives: Drives;
    title: string;
    icon: string;
    /** one computer's answer */
    ask: (drive: ServiceClient<typeof driveContract>) => Promise<T[]>;
    /** every answer, as rows, in the order they show */
    rows: (answers: { computer: string; items: T[] }[]) => PaperWidgetRow[];
    /** what says one computer's answer changed */
    follow: (drive: ServiceClient<typeof driveContract>, changed: () => void) => (() => void)[];
    empty: string;
    emptyHint: string;
}) {
    const ids = createMemo(() => props.drives.connected().map(({ id }) => id).join("\n"));
    const read = createRead(
        async (joined: string) => {
            const computers = joined.split("\n");
            const answers = await Promise.allSettled(computers.map(async (computer) => ({ computer, items: await props.ask(props.drives.on(computer)) })));
            const answered = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
            const failed = answers.find((answer): answer is PromiseRejectedResult => answer.status === "rejected");
            if (answered.length === 0 && failed) throw failed.reason;
            return props.rows(answered);
        },
        // nothing is read until a computer can answer: an empty list would say there is nothing
        { source: () => ids() || false },
    );
    // each connected computer's Drive says when its answer may have changed
    createEffect(
        on(ids, (joined) => {
            for (const computer of joined === "" ? [] : joined.split("\n")) {
                const drive = props.drives.on(computer);
                const off = [...props.follow(drive, () => void read.reload()), drive.onChanged(() => void read.reload())];
                onCleanup(() => off.forEach((stop) => stop()));
            }
        }),
    );
    const rows = () => read.value() ?? [];
    return (
        <Switch>
            <Match when={props.drives.unreachable()}>
                {(why) => <Notice title={props.title} icon={props.icon} message={t("widget.notAnswering")} why={why()} />}
            </Match>
            <Match when={!read.loading() && read.error()}>
                <Notice title={props.title} icon={props.icon} message={t("widget.notAnswering")} why={read.error()} retry={() => void read.reload()} />
            </Match>
            <Match when={!read.value()}>
                <Notice title={props.title} icon={props.icon} message={t("widget.loading")} />
            </Match>
            <Match when={rows().length === 0}>
                <PaperWidget title={props.title} icon={props.icon} onPress={() => props.widget.openPanel()} pressLabel={t("widget.open")}>
                    <PaperWidgetMessage title={props.empty} description={props.emptyHint} />
                </PaperWidget>
            </Match>
            <Match when={rows().length > 0}>
                <PaperWidget title={props.title} icon={props.icon} onPress={() => props.widget.openPanel()} pressLabel={t("widget.open")}>
                    <PaperWidgetRows rows={rows()} />
                </PaperWidget>
            </Match>
        </Switch>
    );
}

function RecentFiles(props: { widget: WidgetContext; drives: Drives }) {
    return (
        <FileList
            {...props}
            title={t("widget.recentFiles")}
            icon="schedule"
            empty={t("recents.empty")}
            emptyHint={t("recents.emptyNote")}
            ask={(drive) => drive.calls.recents()}
            rows={(answers) => {
                const now = Date.now();
                return answers
                    .flatMap(({ computer, items }) => items.map((recent) => ({ computer, ...recent })))
                    .sort((a, b) => b.at - a.at)
                    .map(({ computer, place, at, entry }) => ({ id: `${computer}/${place}//${entry.path}`, label: entry.name, detail: whenLabel(at, now) }));
            }}
            follow={(drive, changed) => [drive.events.recentsChanged(changed), drive.events.changed(changed)]}
        />
    );
}

function Starred(props: { widget: WidgetContext; drives: Drives }) {
    return (
        <FileList
            {...props}
            title={t("sidebar.starred")}
            icon="star"
            empty={t("starred.empty")}
            emptyHint={t("widget.starredEmptyNote")}
            ask={(drive) => drive.calls.starred()}
            rows={(answers) =>
                answers.flatMap(({ computer, items }) =>
                    items.map(({ place, entry }) => ({
                        id: `${computer}/${place}//${entry.path}`,
                        label: entry.name,
                        detail: entry.kind === "folder" ? t("widget.folder") : formatBytes(entry.size),
                    })),
                )
            }
            follow={(drive, changed) => [drive.events.starredChanged(changed), drive.events.changed(changed)]}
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
    // a newer drop's answer is the one that counts
    let latest = 0;

    const send = (files: PaperFileViewFiles) => {
        if (files.files.length === 0 && files.folders.length === 0) return;
        const mine = ++latest;
        batch(() => {
            setFailure(null);
            setOpening(true);
        });
        // Drive opens on this tile's computer and asks where they go
        props.widget.openPanel(files).then(
            () => {
                if (mine === latest) setOpening(false);
            },
            (err: unknown) => {
                if (mine !== latest) return;
                batch(() => {
                    setOpening(false);
                    setFailure({ title: t("widget.notTaken"), why: errorMessage(err) });
                });
            },
        );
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
            readPaperFileViewDrop(event.dataTransfer)?.then(send, (err: unknown) => setFailure({ title: t("widget.unreadDrop"), why: errorMessage(err) }));
        },
    };

    // one line: what's wrong shows whole as the tooltip
    const face = () => {
        const failed = failure();
        if (failed) return { icon: "error", label: failed.title, why: failed.why };
        if (opening()) return { icon: "folder_open", label: t("widget.opening") };
        return { icon: "upload", label: t("widget.dropFiles") };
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
            <PaperWidget onPress={() => input?.click()} pressLabel={t("widget.addFiles")}>
                <div class={styles.zone} data-over={over() ? "" : undefined} data-failed={failure() ? "" : undefined} title={face().why}>
                    <PaperIcon class={styles.icon} aria-hidden="true">
                        {face().icon}
                    </PaperIcon>
                    <span class={styles.label} aria-live="polite">
                        {face().label}
                    </span>
                </div>
            </PaperWidget>
        </div>
    );
}

const mount = (Widget: (props: { widget: WidgetContext; drives: Drives }) => JSX.Element) => (root: HTMLElement, widget: WidgetContext) =>
    render(() => {
        const drives = createDrives();
        return (
            <PaperProvider fullWidth fullHeight>
                <Widget widget={widget} drives={drives} />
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
