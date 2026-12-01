// Picks a folder on one of the computers and links it into Drive.
// The folders come from the service, so this works from a phone or another
// computer as well as on this one. It opens in the home folder, and says
// why a folder can't be linked (it holds Drive's own files) before Link is pressed.
import { batch, createEffect, createSignal, on, onCleanup, Show } from "solid-js";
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
import { errorMessage } from "@mileniumhq/paperapi";
import { driveOn } from "./client";
import styles from "./LinkFolder.module.css";
import type { HostFolder, Place } from "./lib/contract";
import type { Places } from "./places";

export interface LinkFolderProps {
    open: boolean;
    places: Places;
    onClose: () => void;
    onLinked: (computer: string, place: Place) => void;
}

/** The folder Link would link, and why it can't. */
interface Pick {
    name: string;
    path: string;
    cannotLink?: string;
}

export default function LinkFolder(props: LinkFolderProps) {
    const [computer, setComputer] = createSignal<string | null>(null);
    const [pick, setPick] = createSignal<Pick | null>(null);
    const [busy, setBusy] = createSignal(false);
    const linkable = () => {
        const picked = pick();
        return picked && !picked.cannotLink ? picked : null;
    };

    // each time it opens, it starts on the computer Drive can ask
    createEffect(on(() => props.open, (open) => open && setComputer(props.places.reachable()[0] ?? props.places.here())));
    // each opening, and each computer, looks afresh from its home folder; a closing dialog keeps what it shows
    const [look, setLook] = createSignal(0);
    createEffect(on([() => props.open, computer], ([open, id]) => open && id !== null && setLook((n) => n + 1)));

    async function link() {
        const folder = linkable();
        const on = computer();
        if (!folder || on === null) return;
        setBusy(true);
        try {
            props.onLinked(on, await driveOn(on).calls.link({ folder: folder.path }));
        } catch (err) {
            showError(`Couldn't link “${folder.name}”`, err);
        } finally {
            setBusy(false);
        }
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
                        {linkable() ? `Link “${linkable()!.name}”` : "Link"}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" fullWidth class={styles.picker}>
                <Show when={props.places.several()}>
                    <PaperFlex direction="column" fullWidth padding="threefourths">
                        <PaperComputerSelect computers={props.places.computers()} value={computer() ?? undefined} onValueChange={setComputer} fullWidth />
                    </PaperFlex>
                </Show>
                <Show when={look()} keyed>
                    <Folders computer={computer()!} name={props.places.computers().find(({ id }) => id === computer())?.name ?? ""} onPick={setPick} />
                </Show>
                <PaperFlex direction="column" fullWidth class={styles.note}>
                    <PaperText preset="body" color="text-muted" role="status">
                        {pick()?.cannotLink ?? "Its files show in Drive where they are. Nothing is copied or moved."}
                    </PaperText>
                </PaperFlex>
            </PaperFlex>
        </PaperModal>
    );
}

/** A computer's folders: the one chosen is picked, or else the one that's open. */
function Folders(props: { computer: string; name: string; onPick: (pick: Pick | null) => void }) {
    let view: PaperFileViewRef | undefined;
    const browse = (folder: string) => driveOn(props.computer).calls.browse({ folder });

    const [folder, setFolder] = createSignal("");
    const [selection, setSelection] = createSignal<string[]>([]);
    // the last folder that opened, and what was asked for: "" is the home folder
    const [at, setAt] = createSignal<{ asked: string; folder: HostFolder } | null>(null);
    const go = (to: string) =>
        batch(() => {
            setFolder(to);
            setSelection([]);
        });

    async function list(asked: string): Promise<PaperFileViewEntry[]> {
        const listed = await browse(asked);
        if (asked === folder()) {
            const first = at() === null;
            setAt({ asked, folder: listed });
            // the keys go to the folders from the start
            if (first) queueMicrotask(() => view?.focus());
        }
        return listed.folders.map(({ name, path }) => ({ name, path, kind: "folder" }));
    }

    // from the computer's top to the folder that's open
    const trail = () => {
        const open = at()?.folder;
        return open ? [...open.parents, open] : [];
    };
    const goUp = () => {
        const parent = trail().at(-2);
        if (parent) go(parent.path);
    };

    let token = 0;
    onCleanup(() => token++);
    createEffect(
        on([selection, folder, at], async ([[chosen], asked, open]) => {
            const mine = ++token;
            if (chosen === undefined) return props.onPick(open?.asked === asked ? open.folder : null);
            props.onPick(null);
            const name = view?.entry(chosen)?.name ?? chosen;
            // quiet: why it can't be opened is said as why it can't be linked
            const picked: Pick = await browse(chosen).catch((err: unknown) => ({ name, path: chosen, cannotLink: errorMessage(err) }));
            if (mine === token) props.onPick(picked);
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
                onSelectCrumb={(index) => go(trail()[index + 1].path)}
            >
                <PaperButton icon size="tiny" variant="text" title="Home folder" aria-label="Home folder" onClick={() => go("")}>
                    home
                </PaperButton>
            </PaperPageBar>
            <PaperFlex
                direction="column"
                flex
                fullWidth
                minHeight={0}
                onKeyDown={(e: KeyboardEvent) => {
                    if (e.defaultPrevented) return;
                    if (!(e.key === "ArrowUp" && (e.metaKey || e.ctrlKey || e.altKey)) && e.key !== "Backspace") return;
                    e.preventDefault();
                    goUp();
                }}
            >
                <PaperFileView
                    aria-label={at() ? `Folders in ${at()!.folder.name}` : "Folders"}
                    folder={folder()}
                    list={list}
                    flat
                    selection={selection()}
                    // one folder is linked at a time
                    onSelectionChange={(paths) => setSelection(paths.slice(-1))}
                    onOpen={(entry) => go(entry.path)}
                    empty={<PaperEmptyState icon="folder_open" title="No folders in here" description={at()?.folder.cannotLink ? undefined : "You can still link this one."} />}
                    ref={(v) => (view = v)}
                />
            </PaperFlex>
        </>
    );
}
