// Picks folders on any of the computers and links them into Drive.
// The folders come from the service, so this works from a phone or another
// computer as well as on this one. It opens in the computer Drive is showing
// (or this computer's home folder), with the computers one step up when there
// are several, and says why a folder can't be linked (it holds Drive's own
// files) before Link is pressed.
import { batch, createEffect, createMemo, createSignal, on, Show } from "solid-js";
import {
    PaperButton,
    PaperEmptyState,
    PaperFileView,
    PaperFlex,
    PaperModal,
    PaperPageBar,
    PaperText,
    showError,
    type PaperFileViewEntry,
    type PaperFileViewRef,
} from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { isGoUp } from "./keys";
import { t } from "./lang";
import styles from "./LinkFolder.module.css";
import { shortName, type HostFolder, type Place } from "./lib/contract";
import type { Places } from "./places";

export interface LinkFolderProps {
    open: boolean;
    /** the computer Drive is currently showing, if any */
    computer: string | null;
    places: Places;
    onClose: () => void;
    /** the ones that were linked, at least one */
    onLinked: (computer: string, places: Place[]) => void;
}

/** A folder Link would link, and why it can't. */
type Pick = HostFolder["folders"][number];
type Crumb = { name: string; path: string };

export default function LinkFolder(props: LinkFolderProps) {
    // the computer whose folders show; null for the computers themselves
    const [id, setId] = createSignal<string | null>(null);
    const computer = createMemo(() => props.places.computers().find((one) => one.id === id()));
    const [picks, setPicks] = createSignal<readonly Pick[]>([]);
    const [busy, setBusy] = createSignal(false);
    const refusal = () => picks().find(({ cannotLink }) => cannotLink)?.cannotLink;
    const linkable = () => picks().length > 0 && !refusal();

    // each time it opens it starts on the computer Drive is showing when reachable,
    // otherwise the first reachable computer; when the one open is unpaired, the computers show
    const start = () => {
        const reachable = props.places.reachable();
        const preferred = props.computer && reachable.includes(props.computer) ? props.computer : null;
        setId(preferred ?? reachable[0] ?? props.places.here());
    };
    createEffect(on(() => props.open, (open) => open && start()));
    createEffect(on([() => props.open, computer], ([open, at]) => open && id() !== null && !at && (props.places.several() ? setId(null) : start()), { defer: true }));
    const toComputers = () => {
        batch(() => {
            setPicks([]);
            setId(null);
        });
    };
    // each opening, and each computer, looks afresh from its home folder; a closing dialog keeps what it shows
    const [look, setLook] = createSignal(0);
    createEffect(on([() => props.open, id], ([open, at]) => open && at !== null && setLook((n) => n + 1)));

    async function link() {
        const on = id();
        if (!linkable() || on === null) return;
        setBusy(true);
        const linked: Place[] = [];
        for (const folder of picks()) {
            try {
                linked.push(await driveOn(on).calls.link({ folder: folder.path }));
            } catch (err) {
                showError(t("linkFolder.failed", { name: shortName(folder.name) }), err);
            }
        }
        setBusy(false);
        if (linked.length > 0) props.onLinked(on, linked);
    }

    return (
        <PaperModal
            open={props.open}
            onClose={props.onClose}
            title={t("sidebar.linkFolder")}
            size="large"
            noPadding
            footer={
                <>
                    <PaperButton variant="text" onClick={props.onClose}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperButton variant="primary" disabled={!linkable() || busy()} onClick={() => void link()}>
                        {!linkable() ? t("linkFolder.link") : picks().length === 1 ? t("linkFolder.linkNamed", { name: shortName(picks()[0].name, 32) }) : t("linkFolder.linkCount", { count: picks().length })}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" fullWidth class={styles.picker}>
                <Show when={computer()} fallback={<Show when={props.open && id() === null}><Computers places={props.places} onOpen={setId} /></Show>}>
                    {(at) => (
                        <Show when={look()} keyed>
                            <Folders computer={at().id} name={at().name} onPick={setPicks} onComputers={props.places.several() ? toComputers : undefined} />
                        </Show>
                    )}
                </Show>
                <PaperFlex direction="column" fullWidth class={styles.note}>
                    <PaperText preset="body" color="text-muted" role="status">
                        {id() === null ? t("linkFolder.openComputer") : (refusal() ?? t("linkFolder.note", { count: Math.max(picks().length, 1) }))}
                    </PaperText>
                </PaperFlex>
            </PaperFlex>
        </PaperModal>
    );
}

/** A computer's folders: the ones chosen are picked, or else the one that's open. */
function Folders(props: { computer: string; name: string; onPick: (picks: readonly Pick[]) => void; onComputers?: () => void }) {
    let view: PaperFileViewRef | undefined;
    const [folder, setFolder] = createSignal("");
    // from the computer's top to the folder the view is at, whether or not it opens
    const [trail, setTrail] = createSignal<readonly Crumb[]>([]);
    const [selection, setSelection] = createSignal<string[]>([]);
    // the last folder that opened, and what was asked for: "" is the home folder
    const [opened, setOpened] = createSignal<{ asked: string; at: HostFolder } | null>(null);
    const at = () => (opened()?.asked === folder() ? opened()!.at : null);

    const go = (to: readonly Crumb[], select: string[] = []) =>
        batch(() => {
            setFolder(to.at(-1)!.path);
            setTrail(to);
            setSelection(select);
        });
    let home: readonly Crumb[] = [];
    const goHome = () =>
        batch(() => {
            setFolder("");
            setTrail(home);
            setSelection([]);
        });
    const goUp = () => {
        if (trail().length > 1) go(trail().slice(0, -1), [trail().at(-1)!.path]);
        else props.onComputers?.();
    };

    async function list(asked: string): Promise<PaperFileViewEntry[]> {
        const listed = await driveOn(props.computer).calls.browse({ folder: asked });
        if (asked === folder()) {
            const first = opened() === null;
            batch(() => {
                setOpened({ asked, at: listed });
                setTrail([...listed.parents, listed]);
            });
            if (asked === "") home = trail();
            // the keys go to the folders from the start
            if (first) queueMicrotask(() => view?.focus());
        }
        return listed.folders.map(({ name, path }) => ({ name, path, kind: "folder" }));
    }

    createEffect(
        on([at, selection], ([open, paths]) => {
            if (!open) return props.onPick([]);
            const chosen = open.folders.filter(({ path }) => paths.includes(path));
            props.onPick(chosen.length > 0 ? chosen : [open]);
        }),
    );

    return (
        <>
            {/* with several computers, they are the trail's first step: "Computers › Mac › Users" */}
            <PaperPageBar
                dense
                title={props.onComputers ? t("linkFolder.computers") : props.name}
                crumbs={[...(props.onComputers ? [props.name] : []), ...trail().slice(1).map(({ name }) => name)]}
                onSelectCrumb={(index) => {
                    const step = props.onComputers ? index - 1 : index;
                    if (step < -1) props.onComputers?.();
                    else go(trail().slice(0, step + 2));
                }}
            >
                <PaperButton icon size="tiny" variant="text" title={t("linkFolder.home")} aria-label={t("linkFolder.home")} onClick={goHome}>
                    home
                </PaperButton>
            </PaperPageBar>
            <PaperFlex
                direction="column"
                flex
                fullWidth
                minHeight={0}
                onKeyDown={(e: KeyboardEvent) => {
                    if (e.defaultPrevented || !isGoUp(e)) return;
                    e.preventDefault();
                    goUp();
                }}
            >
                <PaperFileView
                    aria-label={trail().length > 0 ? t("picker.foldersIn", { name: trail().at(-1)!.name }) : t("sidebar.folders")}
                    folder={folder()}
                    list={list}
                    flat
                    selection={selection()}
                    onSelectionChange={setSelection}
                    // the view shows the folder that opened last until the next one has
                    onOpen={({ name, path }) => opened() && go([...opened()!.at.parents, opened()!.at, { name, path }])}
                    empty={<PaperEmptyState icon="folder_open" title={t("picker.noFolders")} description={at()?.cannotLink ? undefined : t("linkFolder.noFoldersNote")} />}
                    ref={(v) => (view = v)}
                />
            </PaperFlex>
        </>
    );
}

/** The computers whose folders can be linked: each opens at its home folder. */
function Computers(props: { places: Places; onOpen: (computer: string) => void }) {
    const shown = () => props.places.computers().filter(({ id }) => props.places.reachable().includes(id));
    const [selection, setSelection] = createSignal<string[]>([]);
    return (
        <>
            <PaperPageBar dense title={t("linkFolder.computers")} />
            <PaperFlex direction="column" flex fullWidth minHeight={0}>
                <PaperFileView
                    aria-label={t("linkFolder.computers")}
                    folder=""
                    list={async () => shown().map(({ id, name, icon }) => ({ name, path: id, kind: "folder" as const, icon }))}
                    flat
                    selection={selection()}
                    onSelectionChange={setSelection}
                    onOpen={({ path }) => props.onOpen(path)}
                    empty={<PaperEmptyState icon="cloud_off" title={t("linkFolder.noComputers")} description={t("picker.notConnected")} />}
                />
            </PaperFlex>
        </>
    );
}
