import { createEffect, createMemo, createSignal, For, on, Show, type Component } from "solid-js";
import { PaperBadge, PaperEmptyState, PaperError, PaperLayeredIcon, PaperMediaCard, PaperMediaCardGroup, PaperModal, PaperPage, PaperPresence, PaperProgress, PaperStagger, PaperText, usePaper } from "@mileniumhq/paperui";
import banner from "../../../../../../../branding/library-banners/beta-5/banner.webp";
import { setPanelLaunch } from "../../motion/panelLaunch";
import motion from "../../motion/library.module.css";
import { panelGlyph, publisherLabel, shotPicture, type Library, type LibraryPanel } from "./library";
import LibraryListing from "./LibraryListing";
import styles from "./Library.module.css";
import { t } from "../../../../shared/lang";

export interface LibraryModalProps {
    library: Library;
    open: boolean;
    /** the panel whose page it opens on; the list of every panel without one */
    panelId?: string;
    onClose: () => void;
    onOpenPanel: (computerId: string, panelId: string) => void;
}

// The Panel Library: every panel there is, and a page for each that comes in
// over them.
const LibraryModal: Component<LibraryModalProps> = (props) => {
    const [selectedId, setSelectedId] = createSignal<string | null>(null);
    const paper = usePaper();
    // a card's banner is its panel's first screenshot, from the top
    const bannerOf = (panel: LibraryPanel) => {
        const shot = panel.store?.screenshots[0];
        return shot && shotPicture(shot, paper?.resolvedTheme() === "dark");
    };
    // where the opened panel's icon stood on its card, for its page's to come from
    const [from, setFrom] = createSignal<DOMRectReadOnly | undefined>();
    createEffect(on(() => props.open, (open) => {
        if (!open) return;
        setFrom(undefined);
        setSelectedId(props.panelId ?? null);
        props.library.open();
    }));

    const selected = createMemo(() => props.library.panels.find((panel) => panel.id === selectedId()));
    // still drawn while its page leaves
    const shown = createMemo<LibraryPanel | undefined>((last) => selected() ?? last);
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
            title={t("library.title")}
            crumbs={selected() ? [selected()!.name] : undefined}
            onSelectCrumb={() => setSelectedId(null)}
            onBack={selected() ? () => setSelectedId(null) : undefined}
            size="full"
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
                                    <div class={motion.arrive} role="status">
                                        <PaperText as="p" color="text-subtle">{t("library.loading")}</PaperText>
                                        <PaperProgress aria-label={t("library.loading")} class={styles.progress} />
                                    </div>
                                }
                            >
                                {(why) => <PaperError fill alert title={t("library.loadFailed")} error={why()} action={{ label: t("common.tryAgain"), onClick: props.library.reload }} />}
                            </Show>
                        </div>
                    }
                >
                    <div class={`${styles.page} ${motion.list}`} classList={{ [motion.under]: selected() !== undefined }} inert={selected() !== undefined}>
                        <PaperPage>
                            <img class={`${styles.banner} ${motion.arrive}`} src={banner} alt={t("library.bannerAlt")} />
                            {/* what it last showed stays, under why it couldn't be read again */}
                            <Show when={props.library.error()}>
                                {(why) => <PaperError title={t("library.refreshFailed")} error={why()} action={{ label: t("common.tryAgain"), onClick: props.library.reload }} />}
                            </Show>
                            <Show when={props.library.panels.length === 0}>
                                <PaperEmptyState icon="dashboard" title={t("library.empty")} description={t("library.emptyHint")} />
                            </Show>
                            <PaperStagger as={PaperMediaCardGroup} delay={80}>
                                <For each={props.library.panels}>
                                    {(panel) => (
                                        <PaperMediaCard
                                            banner={bannerOf(panel)}
                                            bannerPosition="top"
                                            plainIcon
                                            icon={<PaperLayeredIcon src={panel.picture} class={styles.icon}>{panelGlyph(panel)}</PaperLayeredIcon>}
                                            title={panel.name}
                                            description={panel.description}
                                            badge={
                                                <Show
                                                    when={props.library.installs[panel.id]}
                                                    fallback={<Show when={panel.installedOn}><PaperBadge variant="monochrome" icon="check">{t("library.added")}</PaperBadge></Show>}
                                                >
                                                    <PaperBadge variant="monochrome">{t("library.addingBadge")}</PaperBadge>
                                                </Show>
                                            }
                                            footerLeft={<PaperText size={2} color="text-subtle">{publisherLabel(panel)}</PaperText>}
                                            footerRight={<PaperText size={2} color="text-subtle">{panel.version ? t("library.version", { version: panel.version }) : "–"}</PaperText>}
                                            onClick={(event) => show(panel, event)}
                                        />
                                    )}
                                </For>
                            </PaperStagger>
                        </PaperPage>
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
