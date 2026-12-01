// Picks a folder on one of the computers and links it into Drive.
// The folders come from the service, so this works from a phone or another
// computer as well as on this one. It opens in the home folder, and says
// why a folder can't be linked (it holds Drive's own files) before Link is pressed.
import { createEffect, createSignal, For, on, Show } from "solid-js";
import {
    PaperButton,
    PaperComputerSelect,
    PaperEmptyState,
    PaperFlex,
    PaperIcon,
    PaperList,
    PaperListItem,
    PaperLoader,
    PaperModal,
    PaperText,
    showError,
} from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import { driveOn } from "./client";
import { COMPUTER, type HostFolder, type Place } from "./lib/contract";
import type { Places } from "./places";

export interface LinkFolderProps {
    open: boolean;
    places: Places;
    onClose: () => void;
    onLinked: (computer: string, place: Place) => void;
}

export default function LinkFolder(props: LinkFolderProps) {
    const [at, setAt] = createSignal<HostFolder | null>(null);
    const [error, setError] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal(false);
    const linkable = () => {
        const folder = at();
        return folder !== null && !folder.cannotLink;
    };
    const [computer, setComputer] = createSignal<string | null>(null);
    let token = 0;

    async function go(folder: string) {
        const mine = ++token;
        const on = computer();
        if (on === null) return;
        setError(null);
        try {
            const listed = await driveOn(on).calls.browse({ folder });
            if (mine === token) setAt(listed);
        } catch (err) {
            if (mine === token) setError(errorMessage(err));
        }
    }

    // each time it opens, or shows another computer, it starts at home
    createEffect(on(() => props.open, (open) => open && setComputer(props.places.reachable()[0] ?? props.places.here())));
    createEffect(
        on([() => props.open, computer], ([open]) => {
            if (!open) return;
            setAt(null);
            void go("");
        }),
    );

    async function link() {
        const folder = at();
        const on = computer();
        if (!folder || !linkable() || on === null) return;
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
            footer={
                <>
                    <PaperButton variant="text" onClick={props.onClose}>
                        Cancel
                    </PaperButton>
                    <PaperButton variant="primary" disabled={!linkable() || busy()} onClick={() => void link()}>
                        {linkable() ? `Link “${at()!.name}”` : "Link"}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="full">
                <PaperComputerSelect computers={props.places.computers()} value={computer() ?? undefined} onValueChange={setComputer} fullWidth />
                <PaperText preset="body" color="text-muted">
                    {at()?.cannotLink ?? "Its files show in Drive where they are. Nothing is copied or moved."}
                </PaperText>
                <PaperFlex direction="row" align="center" gap="half">
                    <PaperButton icon variant="text" size="small" aria-label="Enclosing folder" title="Enclosing folder" disabled={!at()?.parent} onClick={() => at()?.parent && void go(at()!.parent!)}>
                        chevron_left
                    </PaperButton>
                    <PaperFlex flex minWidth={0}>
                        <PaperText preset="label" truncate>
                            {at()?.path === COMPUTER ? at()!.name : (at()?.path ?? "")}
                        </PaperText>
                    </PaperFlex>
                </PaperFlex>
                <Show
                    when={!error()}
                    fallback={
                        <PaperEmptyState icon="error" title="This folder can't be opened" description={error()!}>
                            <PaperButton onClick={() => void go("")}>
                                <PaperIcon zeroHeight>home</PaperIcon>
                                Home folder
                            </PaperButton>
                        </PaperEmptyState>
                    }
                >
                    <Show when={at()} fallback={<PaperLoader loaderStatus="indeterminate" label="Opening" />}>
                        {(folder) => (
                            <Show
                                when={folder().folders.length > 0}
                                fallback={<PaperEmptyState icon="folder_open" title="No folders in here" description={folder().cannotLink ? undefined : "You can still link this one."} />}
                            >
                                <PaperList
                                    name="link-folder"
                                    standalone
                                    buttons
                                    scrollable="y"
                                    aria-label={`Folders in ${folder().name}`}
                                    value={folder().path}
                                    onValueChange={(sub) => void go(String(sub))}
                                >
                                    <For each={folder().folders}>
                                        {(sub) => (
                                            <PaperListItem value={sub.path} icon={folder().path === COMPUTER ? "hard_drive" : "folder"}>
                                                {sub.name}
                                            </PaperListItem>
                                        )}
                                    </For>
                                </PaperList>
                            </Show>
                        )}
                    </Show>
                </Show>
            </PaperFlex>
        </PaperModal>
    );
}
