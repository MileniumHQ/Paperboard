import { createMemo, For, onMount, Show, type Component } from "solid-js";
import { createRead, flyFrom, formatBytes, PaperCard, PaperError, PaperFlex, PaperKeyValue, PaperKeyValueList, PaperLayeredIcon, PaperMarkdown, PaperPage, PaperSectionHeader, PaperStagger, PaperText } from "@mileniumhq/paperui";
import { loadInstalledPanelMedia, storeDescriptionIn, storeListingIn, type StoreRow } from "@mileniumhq/paperapi/internal";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { readPanelListingFile } from "../../lib/shell";
import { panelGlyph, publisherLabel, type LibraryInstall, type LibraryPanel } from "./library";
import LibraryAction from "./LibraryAction";
import LibraryGallery from "./LibraryGallery";
import styles from "./Library.module.css";
import { t } from "../../../../shared/lang";

export interface LibraryListingProps {
    /** one panel for the listing's life */
    panel: LibraryPanel;
    /** where its icon was on its card */
    from?: DOMRectReadOnly;
    install?: LibraryInstall;
    onInstall: () => void;
    onOpen: (icon: Element | null) => void;
}

const InfoSection: Component<{ icon: string; title: string; rows?: StoreRow[] }> = (props) => (
    <Show when={props.rows?.length}>
        <section aria-label={props.title}>
            <PaperFlex direction="column" gap="half" fullWidth>
                <PaperSectionHeader icon={props.icon} title={props.title} />
                <PaperCard padding="sixfourths">
                    <PaperKeyValueList>
                        <For each={props.rows}>{(row) => <PaperKeyValue label={row.name}>{row.detail}</PaperKeyValue>}</For>
                    </PaperKeyValueList>
                </PaperCard>
            </PaperFlex>
        </section>
    </Show>
);

/** One panel's page: what it is, what it looks like, and what it needs and reaches. */
const LibraryListing: Component<LibraryListingProps> = (props) => {
    let icon!: HTMLDivElement;
    onMount(() => {
        if (props.from) void flyFrom(icon, props.from, { speed: "medium" });
    });

    // a panel the registry doesn't list describes itself, from its own files
    const own = createRead(
        async (computerId: string) => (await loadInstalledPanelMedia((path) => readPanelListingFile(computerId, props.panel.id, path), true, currentLanguage())).store ?? null,
        { source: () => (props.panel.listed ? undefined : props.panel.installedOn) },
    );
    const ownListing = createMemo(() => {
        const listing = own.value();
        return listing ? storeListingIn(listing, currentLanguage()) : undefined;
    });
    const store = () => props.panel.store ?? ownListing();
    // a panel's own listing may say what it is in this language
    const description = () => storeDescriptionIn(own.value() ?? undefined, props.panel.description, currentLanguage());

    // the facts every panel has, last on the page like any listing's details
    const information = createMemo((): StoreRow[] => {
        const panel = props.panel;
        return [
            { name: t("library.publisher"), detail: publisherLabel(panel) },
            ...(panel.archiveBytes !== undefined ? [{ name: t("library.size"), detail: formatBytes(panel.archiveBytes) }] : []),
            { name: panel.installedOn ? t("library.installed") : t("library.versionRow"), detail: panel.version ? t("library.version", { version: panel.version }) : t("library.unknown") },
            ...(panel.installedOn && panel.latestVersion && panel.latestVersion !== panel.version ? [{ name: t("library.latest"), detail: t("library.version", { version: panel.latestVersion }) }] : []),
            ...(panel.updatedAt ? [{ name: t("library.updated"), detail: panel.updatedAt }] : []),
        ];
    });

    return (
        <PaperPage role="article" aria-label={props.panel.name} gap="double">
            <header class={styles.hero}>
                <div ref={icon} class={styles.heroIcon}>
                    <PaperLayeredIcon src={props.panel.picture}>{panelGlyph(props.panel)}</PaperLayeredIcon>
                </div>
                <div class={styles.heroText}>
                    <PaperText as="h2" class={styles.title} size={12} weight={800} rounded>{props.panel.name}</PaperText>
                    <PaperText size={4} color="text-subtle">{description() || t("library.noDescription")}</PaperText>
                </div>
                <LibraryAction
                    panel={props.panel}
                    install={props.install}
                    onInstall={() => props.onInstall()}
                    onOpen={() => props.onOpen(icon.querySelector("[data-paper-layered-icon]"))}
                />
            </header>
            <PaperStagger class={styles.sections} delay={60}>
                <Show when={own.error()}>
                    {(why) => <PaperError title={t("library.detailsFailed")} error={why()} action={{ label: t("common.tryAgain"), onClick: () => void own.reload() }} />}
                </Show>
                <Show when={store()?.screenshots.length}>
                    <LibraryGallery panelName={props.panel.name} shots={store()!.screenshots} />
                </Show>
                <Show when={store()?.about}>{(about) => <section aria-label={t("library.about")}><PaperMarkdown text={about()} /></section>}</Show>
                <InfoSection icon="memory" title={t("library.requirements")} rows={store()?.requirements} />
                <InfoSection icon="public" title={t("library.services")} rows={store()?.services} />
                <InfoSection icon="favorite" title={t("library.credits")} rows={store()?.credits} />
                <InfoSection icon="info" title={t("library.information")} rows={information()} />
            </PaperStagger>
        </PaperPage>
    );
};

export default LibraryListing;
