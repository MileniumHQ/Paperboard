// Picks folders on one of the computers and links them into Drive.
// The folders come from the service, so this works from a phone or another
// computer as well as on this one. It opens in the home folder, and says
// why a folder can't be linked (it holds Drive's own files) before Link is pressed.
import { batch, createEffect, createMemo, createSignal, on, Show } from "solid-js";
import {
    PaperButton,
    PaperComputerSelect,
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
import styles from "./LinkFolder.module.css";
import type { HostFolder, Place } from "./lib/contract";
import type { Places } from "./places";

export interface LinkFolderProps {
    open: boolean;
    places: Places;
    onClose: () => void;
    /** the ones that were linked, at least one */
    onLinked: (computer: string, places: Place[]) => void;
}

/** A folder Link would link, and why it can't. */
type Pick = HostFolder["folders"][number];
type Crumb = { name: string; path: string };

export default function LinkFolder(props: LinkFolderProps) {
    const [id, setId] = createSignal<string | null>(null);
    const computer = createMemo(() => props.places.computers().find((one) => one.id === id()));
    const [picks, setPicks] = createSignal<readonly Pick[]>([]);
    const [busy, setBusy] = createSignal(false);
    const refusal = () => picks().find(({ cannotLink }) => cannotLink)?.cannotLink;
    const linkable = () => picks().length > 0 && !refusal();

    // each time it opens, or its computer is unpaired, it starts on the one Drive can ask
    const start = () => setId(props.places.reachable()[0] ?? props.places.here());
    createEffect(on(() => props.open, (open) => open && start()));
    createEffect(on([() => props.open, computer], ([open, at]) => open && !at && start(), { defer: true }));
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
                showError(`Couldn't link “${folder.name}”`, err);
            }
        }
        setBusy(false);
        if (linked.length > 0) props.onLinked(on, linked);
    }

    return (
        <PaperModal
            open={props.open}
            onClose={props.onClose}
            title="Link a folder"
            size="large"
            noPadding
            footer={
                <>
                    <PaperButton variant="text" onClick={props.onClose}>
                        Cancel
                    </PaperButton>
                    <PaperButton variant="primary" disabled={!linkable() || busy()} onClick={() => void link()}>
                        {!linkable() ? "Link" : picks().length === 1 ? `Link “${picks()[0].name}”` : `Link ${picks().length} folders`}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" fullWidth class={styles.picker}>
                <Show when={props.places.several()}>
                    <PaperFlex direction="column" fullWidth padding="threefourths">
                        <PaperComputerSelect computers={props.places.computers()} value={id() ?? undefined} onValueChange={setId} fullWidth />
                    </PaperFlex>
                </Show>
                <Show when={computer()}>
                    {(at) => (
                        <Show when={look()} keyed>
                            <Folders computer={at().id} name={at().name} onPick={setPicks} />
                        </Show>
                    )}
                </Show>
                <PaperFlex direction="column" fullWidth class={styles.note}>
                    <PaperText preset="body" color="text-muted" role="status">
                        {refusal() ?? `${picks().length > 1 ? "Their" : "Its"} files show in Drive where they are. Nothing is copied or moved.`}
                    </PaperText>
                </PaperFlex>
            </PaperFlex>
        </PaperModal>
    );
}

/** A computer's folders: the ones chosen are picked, or else the one that's open. */
function Folders(props: { computer: string; name: string; onPick: (picks: readonly Pick[]) => void }) {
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
            <PaperPageBar
                dense
                title={props.name}
                crumbs={trail()
                    .slice(1)
                    .map(({ name }) => name)}
                onSelectCrumb={(index) => go(trail().slice(0, index + 2))}
            >
                <PaperButton icon size="tiny" variant="text" title="Home folder" aria-label="Home folder" onClick={goHome}>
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
                    aria-label={trail().length > 0 ? `Folders in ${trail().at(-1)!.name}` : "Folders"}
                    folder={folder()}
                    list={list}
                    flat
                    selection={selection()}
                    onSelectionChange={setSelection}
                    // the view shows the folder that opened last until the next one has
                    onOpen={({ name, path }) => opened() && go([...opened()!.at.parents, opened()!.at, { name, path }])}
                    empty={<PaperEmptyState icon="folder_open" title="No folders in here" description={at()?.cannotLink ? undefined : "You can still link this one."} />}
                    ref={(v) => (view = v)}
                />
            </PaperFlex>
        </>
    );
}
