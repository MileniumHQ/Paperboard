import { createEffect, createMemo, createSignal, For, on, Show, type Component } from "solid-js";
import { PaperEmptyState, PaperError, PaperInput, PaperLayeredIcon, PaperModal, PaperPresence, PaperProgress, PaperStagger, PaperText } from "@mileniumhq/paperui";
import { setPanelLaunch } from "../../motion/panelLaunch";
import motion from "../../motion/library.module.css";
import type { Library, LibraryPanel } from "./library";
import LibraryAction from "./LibraryAction";
import LibraryListing from "./LibraryListing";
import styles from "./Library.module.css";

export interface LibraryModalProps {
    library: Library;
    open: boolean;
    onClose: () => void;
    onOpenPanel: (computerId: string, panelId: string) => void;
}

// The Panel Library: every panel there is, and a page for each that comes in
// over the list.
const LibraryModal: Component<LibraryModalProps> = (props) => {
    const [search, setSearch] = createSignal("");
    const [selectedId, setSelectedId] = createSignal<string | null>(null);
    // where the opened panel's icon stood in the list, for its page's to come from
    const [from, setFrom] = createSignal<DOMRectReadOnly | undefined>();
    createEffect(on(() => props.open, (open) => {
        if (!open) return;
        setSearch("");
        setSelectedId(null);
        props.library.open();
    }));

    const selected = createMemo(() => props.library.panels.find((panel) => panel.id === selectedId()));
    // still drawn while its page leaves
    const shown = createMemo<LibraryPanel | undefined>((last) => selected() ?? last);
    const found = createMemo(() => {
        const words = search().trim().toLowerCase().split(/\s+/).filter(Boolean);
        return props.library.panels.filter((panel) => {
            const text = `${panel.name} ${panel.description ?? ""} ${panel.publisher ?? ""}`.toLowerCase();
            return words.every((word) => text.includes(word));
        });
    });

    const show = (panel: LibraryPanel, event: MouseEvent) => {
        setFrom((event.currentTarget as HTMLElement).querySelector("[data-paper-layered-icon]")?.getBoundingClientRect());
        setSelectedId(panel.id);
    };
    const openPanel = (panel: LibraryPanel, icon: Element | null) => {
        if (!panel.installedOn) throw new Error(`${panel.id} is opened from the library, and no computer has it`);
        if (icon) setPanelLaunch(`${panel.installedOn}::${panel.id}`, icon.getBoundingClientRect());
        props.onClose();
        props.onOpenPanel(panel.installedOn, panel.id);
    };

    return (
        <PaperModal
            open={props.open}
            onClose={() => props.onClose()}
            title="Panel Library"
            crumbs={selected() ? [selected()!.name] : undefined}
            onSelectCrumb={() => setSelectedId(null)}
            onBack={selected() ? () => setSelectedId(null) : undefined}
            size="large"
            noPadding
            class={styles.modal}
        >
            <div class={styles.pages}>
                <Show
                    when={props.library.loaded()}
                    fallback={
                        <div class={styles.wait}>
                            <Show
                                when={props.library.error()}
                                fallback={
                                    <div class={motion.arrive}>
                                        <PaperText as="p" color="text-subtle">Loading Panel Library…</PaperText>
                                        <PaperProgress aria-label="Loading Panel Library…" class={styles.progress} />
                                    </div>
                                }
                            >
                                {(why) => <PaperError fill alert title="Couldn't load the Panel Library" error={why()} action={{ label: "Try again", onClick: props.library.reload }} />}
                            </Show>
                        </div>
                    }
                >
                    <div class={`${styles.page} ${motion.list}`} classList={{ [motion.under]: selected() !== undefined }} inert={selected() !== undefined}>
                        <PaperInput fullWidth icon="search" label="Search" value={search()} onInput={(event) => setSearch(event.currentTarget.value)} />
                        {/* what it last showed stays, under why it couldn't be read again */}
                        <Show when={props.library.error()}>
                            {(why) => <PaperError title="Couldn't refresh the Panel Library" error={why()} action={{ label: "Try again", onClick: props.library.reload }} />}
                        </Show>
                        <Show when={found().length === 0}>
                            <PaperEmptyState
                                icon={search() ? "search_off" : "dashboard"}
                                title={search() ? "No panels found" : "No panels published yet"}
                                description={search() ? `Nothing in the library matches "${search().trim()}".` : undefined}
                            />
                        </Show>
                        <PaperStagger class={styles.list} step={35}>
                            <For each={found()}>
                                {(panel) => (
                                    <div class={styles.row}>
                                        <button type="button" class={styles.open} onClick={(event) => show(panel, event)}>
                                            <PaperLayeredIcon src={panel.picture} class={styles.icon}>{panel.icon ?? "dashboard"}</PaperLayeredIcon>
                                            <span class={styles.words}>
                                                <PaperText size={3} weight={700}>{panel.name}</PaperText>
                                                <PaperText size={2} color="text-subtle" class={styles.description}>{panel.description}</PaperText>
                                            </span>
                                        </button>
                                        <LibraryAction
                                            panel={panel}
                                            install={props.library.installs[panel.id]}
                                            onInstall={() => void props.library.install(panel)}
                                            onOpen={(button) => openPanel(panel, button.parentElement!.querySelector("[data-paper-layered-icon]"))}
                                        />
                                    </div>
                                )}
                            </For>
                        </PaperStagger>
                    </div>
                    <PaperPresence when={selected()} enterClass={motion.listingIn} exitClass={motion.listingOut}>
                        <div class={styles.page}>
                            <Show when={shown()?.id} keyed>
                                <LibraryListing
                                    panel={shown()!}
                                    from={from()}
                                    install={props.library.installs[shown()!.id]}
                                    onInstall={() => void props.library.install(shown()!)}
                                    onOpen={(icon) => openPanel(shown()!, icon)}
                                />
                            </Show>
                        </div>
                    </PaperPresence>
                </Show>
            </div>
        </PaperModal>
    );
};

export default LibraryModal;
