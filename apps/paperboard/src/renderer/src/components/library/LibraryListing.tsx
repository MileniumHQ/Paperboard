import { createMemo, createSignal, For, onMount, Show, type Component } from "solid-js";
import { createRead, flyFrom, formatBytes, PaperError, PaperKeyValue, PaperKeyValueList, PaperLayeredIcon, PaperMarkdown, PaperPreviewModal, PaperSectionHeader, PaperStagger, PaperText, usePaper } from "@mileniumhq/paperui";
import { loadInstalledPanelMedia, type StoreRow, type StoreScreenshot } from "@mileniumhq/paperapi/internal";
import { readPanelListingFile } from "../../lib/shell";
import type { LibraryInstall, LibraryPanel } from "./library";
import LibraryAction from "./LibraryAction";
import styles from "./Library.module.css";

export interface LibraryListingProps {
    /** one panel for the listing's life */
    panel: LibraryPanel;
    /** where its icon was in the list */
    from?: DOMRectReadOnly;
    install?: LibraryInstall;
    onInstall: () => void;
    onOpen: (icon: Element | null) => void;
}

const Rows: Component<{ icon: string; title: string; rows?: StoreRow[] }> = (props) => (
    <Show when={props.rows?.length}>
        <section class={styles.section} aria-label={props.title}>
            <PaperSectionHeader icon={props.icon} title={props.title} />
            <PaperKeyValueList>
                <For each={props.rows}>{(row) => <PaperKeyValue label={row.name}>{row.detail}</PaperKeyValue>}</For>
            </PaperKeyValueList>
        </section>
    </Show>
);

/** One panel's page: what it is, what it looks like, and what it needs and reaches. */
const LibraryListing: Component<LibraryListingProps> = (props) => {
    const paper = usePaper();
    let icon: HTMLDivElement | undefined;
    onMount(() => {
        if (props.from && icon) void flyFrom(icon, props.from, { speed: "medium" });
    });

    // a panel the registry doesn't list describes itself, from its own files
    const own = createRead(
        async (computerId: string) => (await loadInstalledPanelMedia((path) => readPanelListingFile(computerId, props.panel.id, path), true)).store ?? null,
        { source: () => (props.panel.listed ? undefined : props.panel.installedOn) },
    );
    const store = () => props.panel.store ?? own.value() ?? undefined;
    const picture = (shot: StoreScreenshot) => (paper?.resolvedTheme() === "dark" ? shot.dark ?? shot.light : shot.light);
    const [preview, setPreview] = createSignal<StoreScreenshot | null>(null);

    const facts = createMemo((): StoreRow[] => [
        { name: "Publisher", detail: props.panel.publisher || "Not provided" },
        ...(props.panel.version ? [{ name: "Version", detail: props.panel.version }] : []),
        ...(props.panel.archiveBytes !== undefined ? [{ name: "Size", detail: formatBytes(props.panel.archiveBytes) }] : []),
        ...(props.panel.updatedAt ? [{ name: "Updated", detail: props.panel.updatedAt }] : []),
    ]);

    return (
        <>
            <header class={styles.hero}>
                <div ref={icon} class={styles.heroIcon}>
                    <PaperLayeredIcon src={props.panel.picture}>{props.panel.icon ?? "dashboard"}</PaperLayeredIcon>
                </div>
                <div class={styles.words}>
                    <PaperText as="h2" size={8} weight={800} rounded>{props.panel.name}</PaperText>
                    <PaperText size={3} color="text-subtle">{props.panel.description}</PaperText>
                </div>
                <LibraryAction
                    large
                    panel={props.panel}
                    install={props.install}
                    onInstall={() => props.onInstall()}
                    onOpen={() => props.onOpen(icon?.querySelector("[data-paper-layered-icon]") ?? null)}
                />
            </header>
            <PaperStagger class={styles.sections} delay={60}>
                <dl class={styles.facts}>
                    <For each={facts()}>
                        {(fact) => (
                            <div class={styles.fact}>
                                <PaperText as="dt" preset="hint">{fact.name}</PaperText>
                                <PaperText as="dd" size={2} weight={700}>{fact.detail}</PaperText>
                            </div>
                        )}
                    </For>
                </dl>
                <Show when={own.error()}>
                    {(why) => <PaperError title="Couldn't load this panel's details" error={why()} action={{ label: "Try again", onClick: () => void own.reload() }} />}
                </Show>
                <Show when={store()?.screenshots.length}>
                    <div class={styles.shots} role="group" aria-label="Screenshots" tabIndex={0}>
                        <For each={store()!.screenshots}>
                            {(shot, index) => (
                                <button type="button" class={styles.shot} onClick={() => setPreview(shot)}>
                                    <img src={picture(shot)} alt={shot.alt ?? `${props.panel.name} screenshot ${index() + 1}`} decoding="async" draggable={false} />
                                </button>
                            )}
                        </For>
                    </div>
                </Show>
                <Show when={store()?.about}>{(about) => <PaperMarkdown text={about()} />}</Show>
                <Rows icon="memory" title="Recommended system" rows={store()?.requirements} />
                <Rows icon="public" title="Services used" rows={store()?.services} />
                <Rows icon="favorite" title="Special thanks" rows={store()?.credits} />
            </PaperStagger>
            <PaperPreviewModal
                open={preview() !== null}
                onClose={() => setPreview(null)}
                src={preview() ? picture(preview()!) : undefined}
                name={preview()?.alt ?? `${props.panel.name} screenshot`}
                kind="image"
            />
        </>
    );
};

export default LibraryListing;
