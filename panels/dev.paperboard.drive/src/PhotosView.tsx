// Photos: every computer's photos on one timeline, and the albums made of them.
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import {
    createHostBars,
    formatBytes,
    createPlace,
    PaperButton,
    PaperButtonGroup,
    PaperContextMenu,
    PaperContextMenuHeader,
    PaperContextMenuItem,
    PaperEmptyState,
    PaperFlex,
    PaperInput,
    PaperLoader,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperModal,
    PaperQuote,
    PaperSeparator,
    PaperText,
    useContextMenuState,
} from "@mileniumhq/paperui";
import AddToAlbum from "./AddToAlbum";
import { driveOn } from "./client";
import type { Downloads } from "./downloads";
import { downloadFound, trashFound } from "./foundActions";
import type { FoundViewProps } from "./FoundView";
import type { DescribedPhotos } from "./describedPhotos";
import { elsewhere, isMac, keyName, mod } from "./keys";
import { t } from "./lang";
import { parentOf, shortName } from "./lib/contract";
import { createFiles } from "./lib/files";
import { MODEL_BYTES } from "./lib/searchModel";
import PhotoGrid, { takenText, type PhotoGridRef } from "./PhotoGrid";
import type { Album, PhotoHere, PhotosHere } from "./photos";
import { whereOf, type Places } from "./places";
import { createPreview } from "./preview";
import { StarItem, type Stars } from "./stars";
import type { Undo } from "./undo";
import styles from "./Photos.module.css";
import bar from "./Browser.module.css";

export interface PhotosViewProps {
    photos: PhotosHere;
    described: DescribedPhotos;
    places: Places;
    downloads: Downloads;
    undo: Undo;
    stars: Stars;
    onShow: FoundViewProps["onShow"];
}

export default function PhotosView(props: PhotosViewProps) {
    const [tab, setTab] = createSignal<"timeline" | "albums">("timeline");
    const [albumId, setAlbumId] = createSignal<string | null>(null);
    // an album that's deleted, or whose last photo leaves, closes
    const album = createMemo(() => props.photos.albums().find(({ id }) => id === albumId()) ?? null);
    createEffect(on(album, (now, was) => was && !now && setAlbumId(null), { defer: true }));
    createPlace({ open: () => album() !== null, title: () => shortName(album()?.name ?? "", 36), onBack: () => setAlbumId(null) });

    // ---------------------------------------------------------------- finding, among all of them
    let searchInput!: HTMLInputElement;
    const [finding, setFinding] = createSignal(false);
    const find = () => {
        setFinding(true);
        // with search off there's nothing to type in yet
        queueMicrotask(() => props.described.on() && searchInput.focus());
    };
    const stopFinding = () =>
        batch(() => {
            setFinding(false);
            props.described.setQuery("");
        });
    const offering = () => finding() && !props.described.on();
    const searching = () => finding() && props.described.active();
    createEffect(on(props.described.query, () => grid?.toTop(), { defer: true }));
    const foundNote = () => {
        if (!searching()) return "";
        if (props.described.searching()) return t("search.searching");
        const off = props.places.off();
        return [shown().length > 0 ? t("photos.count", { count: shown().length }) : "", off.length > 0 ? t("search.off", { computers: off.join(", ") }) : ""].filter(Boolean).join(" · ");
    };
    const searchFailures = () => [...props.described.failed().map(({ why }) => why), ...props.described.unasked()];
    const onFindKey = (e: KeyboardEvent) => {
        if (e.defaultPrevented || !root.isConnected || root.offsetParent === null || elsewhere(e.target) || !mod(e) || e.shiftKey || e.key.toLowerCase() !== "f") return;
        e.preventDefault();
        find();
    };
    document.addEventListener("keydown", onFindKey);
    onCleanup(() => document.removeEventListener("keydown", onFindKey));
    const searchMenu = useContextMenuState();
    const [turningOff, setTurningOff] = createSignal(false);

    const shown = () => (searching() ? props.described.found() : tab() === "timeline" ? props.photos.timeline() : (album()?.photos ?? []));
    const inAlbums = () => tab() === "albums" && !album() && !searching();

    // ---------------------------------------------------------------- choosing
    const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set());
    const [selecting, setSelecting] = createSignal(false);
    const choose = (keys: ReadonlySet<string>) =>
        batch(() => {
            setPicked(keys);
            setSelecting(keys.size > 0);
        });
    const chosen = createMemo(() => (picked().size === 0 ? [] : shown().filter(({ key }) => picked().has(key))));
    // another view begins with nothing chosen
    createEffect(on([tab, albumId, searching, props.described.query], () => choose(new Set()), { defer: true }));
    // what went (deleted, or its disk pulled out) isn't chosen any more
    createEffect(
        on(
            () => picked().size > 0 && chosen().length < picked().size,
            (some) => some && choose(new Set(chosen().map(({ key }) => key))),
        ),
    );
    let root!: HTMLDivElement;
    const onEscape = (e: KeyboardEvent) => {
        // in a window over the photos, it closes that
        if (e.key !== "Escape" || e.defaultPrevented || (e.target as Element).closest("[role=dialog]")) return;
        if (selecting()) choose(new Set());
        else if (finding()) stopFinding();
        else if (album()) setAlbumId(null);
        else return;
        e.preventDefault();
    };

    // ---------------------------------------------------------------- what's done to them
    const found = (photos: readonly PhotoHere[]) => photos.flatMap((photo) => props.photos.found(photo) ?? []);
    const starring = (photos: readonly PhotoHere[]) => found(photos).map(({ place, entry }) => ({ place, path: entry.path }));
    const download = (photos: readonly PhotoHere[]) => downloadFound(props.downloads, found(photos));
    const remove = (photos: readonly PhotoHere[]) => void trashFound(props.undo, found(photos));
    const [adding, setAdding] = createSignal<readonly PhotoHere[] | null>(null);
    const done = (act: (photos: readonly PhotoHere[]) => void) => {
        act(chosen());
        choose(new Set());
    };

    // ---------------------------------------------------------------- looking at one
    let grid: PhotoGridRef | undefined;
    const files = new Map<string, ReturnType<typeof createFiles>>();
    const look = createPreview({
        step: (delta) => {
            const next = grid?.step(delta);
            if (next && next.key !== looking) open(next);
        },
        closed: () => grid?.focus(),
        onDownload: (entry) => {
            const one = shown().find(({ key, path }) => key === looking && path === entry.path);
            if (one) download([one]);
        },
        onDispose: () => files.forEach((of) => of.clear()),
    });
    let looking = "";
    const open = (photo: PhotoHere) => {
        const one = props.photos.found(photo);
        if (!one) return;
        looking = photo.key;
        let reads = files.get(one.place.key);
        if (!reads) files.set(one.place.key, (reads = createFiles(driveOn(one.place.computer).calls, one.place.id)));
        look.open(one.entry, reads, whereOf(one.place, one.entry.path), [
            { label: t("photos.taken"), value: takenText(photo.taken, { dateStyle: "medium", timeStyle: "short" }) },
            { label: t("photos.dimensions"), value: t("photos.pixels", { width: photo.width, height: photo.height }) },
        ]);
    };

    // ---------------------------------------------------------------- menus
    const menu = useContextMenuState();
    const [menuOn, setMenuOn] = createSignal<readonly PhotoHere[]>([]);
    const one = () => (menuOn().length === 1 ? menuOn()[0]! : null);
    const openMenu = (e: MouseEvent, photo: PhotoHere) => {
        // on one of those chosen, it's for all of them
        setMenuOn(picked().has(photo.key) ? chosen() : [photo]);
        menu.openAtMouse(e);
    };
    const years = createMemo(() => [...new Set(shown().map(({ taken }) => new Date(taken).getUTCFullYear()))]);
    const yearMenu = useContextMenuState();
    const albumMenu = useContextMenuState();
    const [albumMenuOn, setAlbumMenuOn] = createSignal<Album | null>(null);

    // ---------------------------------------------------------------- an album's name, and its end
    const [renaming, setRenaming] = createSignal<Album | null>(null);
    const [name, setName] = createSignal("");
    const rename = () => {
        const of = renaming();
        const to = name().trim();
        setRenaming(null);
        if (of && to && to !== of.name) void props.photos.rename(of, to);
    };
    const [deleting, setDeleting] = createSignal<Album | null>(null);
    // what it says stays while its window leaves
    const deletingShown = createMemo<Album | null>((last) => deleting() ?? last, null);

    const hostBars = createHostBars();

    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0} ref={(el: HTMLDivElement) => (root = el)} class={bar.app} onKeyDown={onEscape}>
            <PaperFlex direction="row" align="center" gap="half" class={bar.bar}>
                <Show
                    when={selecting()}
                    fallback={
                        <Show
                            when={finding()}
                            fallback={
                                <>
                                    <Show
                                        when={album()}
                                        fallback={
                                            <PaperButtonGroup size="small" aria-label={t("viewBar.view")}>
                                                <PaperButton aria-pressed={tab() === "timeline"} onClick={() => setTab("timeline")}>
                                                    {t("photos.all")}
                                                </PaperButton>
                                                <PaperButton aria-pressed={tab() === "albums"} onClick={() => setTab("albums")}>
                                                    {t("albums.label")}
                                                </PaperButton>
                                            </PaperButtonGroup>
                                        }
                                    >
                                        {(of) => (
                                            <Show when={!hostBars()}>
                                                <PaperButton icon variant="text" size="small" aria-label={t("viewBar.up")} title={t("viewBar.up")} onClick={() => setAlbumId(null)}>
                                                    chevron_left
                                                </PaperButton>
                                                <PaperText preset="label" truncate>
                                                    {of().name}
                                                </PaperText>
                                            </Show>
                                        )}
                                    </Show>
                                    <span class={styles.space} />
                                    <PaperButton icon variant="text" size="small" aria-label={t("describe.label")} title={t("describe.labelWithKey", { key: keyName("F") })} onClick={find}>
                                        search
                                    </PaperButton>
                                    <Show when={!inAlbums() && years().length > 1}>
                                        <PaperButton icon variant="text" size="small" aria-label={t("photos.goToYear")} title={t("photos.goToYear")} aria-haspopup="menu" onClick={(e) => yearMenu.openBelow(e.currentTarget, { align: "right" })}>
                                            calendar_month
                                        </PaperButton>
                                    </Show>
                                    <Show when={album()}>
                                        {(of) => (
                                            <PaperButton
                                                icon
                                                variant="text"
                                                size="small"
                                                aria-label={t("albums.more")}
                                                title={t("albums.more")}
                                                aria-haspopup="menu"
                                                onClick={(e) => {
                                                    setAlbumMenuOn(of());
                                                    albumMenu.openBelow(e.currentTarget, { align: "right" });
                                                }}
                                            >
                                                more_horiz
                                            </PaperButton>
                                        )}
                                    </Show>
                                    <Show when={!inAlbums() && shown().length > 0}>
                                        <PaperButton variant="text" size="small" onClick={() => setSelecting(true)}>
                                            {t("photos.select")}
                                        </PaperButton>
                                    </Show>
                                </>
                            }
                        >
                            <Show when={props.described.on()} fallback={<span class={styles.space} />}>
                                <PaperInput
                                    ref={(el) => (searchInput = el)}
                                    size="small"
                                    icon="search"
                                    fullWidth
                                    aria-label={t("describe.placeholder")}
                                    placeholder={t("describe.placeholder")}
                                    value={props.described.query()}
                                    onInput={(e) => props.described.setQuery(e.currentTarget.value)}
                                />
                                <PaperButton icon variant="text" size="small" aria-label={t("describe.more")} title={t("describe.more")} aria-haspopup="menu" onClick={(e) => searchMenu.openBelow(e.currentTarget, { align: "right" })}>
                                    more_horiz
                                </PaperButton>
                            </Show>
                            <PaperButton icon variant="text" size="small" aria-label={t("search.close")} title={t("search.closeWithKey")} onClick={stopFinding}>
                                close
                            </PaperButton>
                        </Show>
                    }
                >
                    <PaperButton icon variant="text" size="small" aria-label={t("common.cancel")} title={t("common.cancel")} onClick={() => choose(new Set())}>
                        close
                    </PaperButton>
                    <PaperText preset="label" truncate aria-live="polite" class={styles.space}>
                        {picked().size === 0 ? t("photos.choose") : t("photos.selected", { count: picked().size })}
                    </PaperText>
                    <PaperButton icon variant="text" size="small" disabled={picked().size === 0} aria-label={t("albums.add")} title={t("albums.add")} onClick={() => setAdding(chosen())}>
                        photo_album
                    </PaperButton>
                    <PaperButton icon variant="text" size="small" disabled={picked().size === 0} aria-label={t("common.download")} title={t("common.download")} onClick={() => done(download)}>
                        download
                    </PaperButton>
                    <PaperButton icon variant="text" size="small" disabled={picked().size === 0} aria-label={t("common.moveToTrash")} title={t("common.moveToTrash")} onClick={() => done(remove)}>
                        delete
                    </PaperButton>
                </Show>
            </PaperFlex>
            <Show when={finding() && props.described.on() && (foundNote() || props.described.progress())}>
                <PaperFlex direction="row" align="center" gap="half" class={bar.scope}>
                    <PaperText preset="caption" color="text-muted" role="status">
                        {foundNote()}
                    </PaperText>
                    <PaperFlex flex />
                    <PaperText preset="caption" color="text-muted">
                        {props.described.progress()}
                    </PaperText>
                </PaperFlex>
            </Show>
            <Show when={finding() && searchFailures().length > 0}>
                <PaperFlex padding="half" fullWidth>
                    <PaperQuote variant="warning" icon="cloud_off" title={t("describe.failed")}>
                        <PaperFlex direction="column" align="start" gap="half">
                            <For each={searchFailures()}>{(why) => <PaperText preset="body">{why}</PaperText>}</For>
                            <Show when={props.described.failed().length > 0}>
                                <PaperButton size="small" onClick={() => props.described.failed().forEach(({ id }) => props.described.retry(id))}>
                                    {t("common.tryAgain")}
                                </PaperButton>
                            </Show>
                        </PaperFlex>
                    </PaperQuote>
                </PaperFlex>
            </Show>
            <Show when={props.photos.failed().length > 0}>
                <PaperFlex padding="half" fullWidth>
                    <PaperQuote variant="warning" icon="cloud_off" title={t("photos.failed")}>
                        <PaperFlex direction="column" gap="half">
                            <For each={props.photos.failed()}>{({ why }) => <PaperText preset="body">{why}</PaperText>}</For>
                        </PaperFlex>
                    </PaperQuote>
                </PaperFlex>
            </Show>
            <PaperFlex direction="column" flex minHeight={0}>
                <Show
                    when={!offering()}
                    fallback={
                        <Offer
                            onTurnOn={() => {
                                props.described.turnOn();
                                find();
                            }}
                        />
                    }
                >
                    <Show
                        when={!inAlbums()}
                        fallback={
                            <Show when={props.photos.albums().length > 0} fallback={<PaperFlex flex align="center" justify="center"><PaperEmptyState icon="photo_album" title={t("albums.empty")} description={t("albums.emptyNote")} /></PaperFlex>}>
                                <div class={styles.albums}>
                                    <PaperMediaCardGroup minCardWidth="field-wide">
                                        <For each={props.photos.albums().map(({ id }) => id)}>
                                            {(id) => (
                                                <AlbumCard
                                                    id={id}
                                                    photos={props.photos}
                                                    onOpen={() => setAlbumId(id)}
                                                    onMenu={(e, of) => {
                                                        e.preventDefault();
                                                        setAlbumMenuOn(of);
                                                        albumMenu.openAtMouse(e);
                                                    }}
                                                />
                                            )}
                                        </For>
                                    </PaperMediaCardGroup>
                                </div>
                            </Show>
                        }
                    >
                        <Show
                            when={shown().length > 0}
                            fallback={
                                <PaperFlex flex align="center" justify="center">
                                    <Show
                                        when={!searching()}
                                        fallback={
                                            <Show when={!props.described.searching()} fallback={<PaperLoader loaderStatus="indeterminate" delay={300} />}>
                                                <PaperEmptyState icon="image_search" title={t("describe.none")} description={props.described.progress() ? t("describe.noneYet") : t("describe.noneNote")} />
                                            </Show>
                                        }
                                    >
                                        <Show when={!props.photos.looking()} fallback={<PaperLoader loaderStatus="indeterminate" delay={300} label={t("photos.looking")} />}>
                                            <PaperEmptyState icon="photo_library" title={t("photos.empty")} description={t("photos.emptyNote")} />
                                        </Show>
                                    </Show>
                                </PaperFlex>
                            }
                        >
                            <Show when={searching() ? "found" : (albumId() ?? "timeline")} keyed>
                                <PhotoGrid
                                    ref={(made) => (grid = made)}
                                    label={album()?.name ?? t("sidebar.photos")}
                                    photos={shown()}
                                    byMonth={!searching()}
                                    tiles={props.photos.tiles}
                                    selected={picked()}
                                    selecting={selecting()}
                                    onSelect={choose}
                                    onOpen={open}
                                    onDelete={() => chosen().length > 0 && done(remove)}
                                    onMenu={openMenu}
                                />
                            </Show>
                        </Show>
                    </Show>
                </Show>
            </PaperFlex>

            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <PaperContextMenuHeader>{one() ? takenText(one()!.taken, { dateStyle: "long" }) : t("photos.selected", { count: menuOn().length })}</PaperContextMenuHeader>
                <Show when={one()}>
                    {(photo) => (
                        <>
                            <PaperContextMenuItem icon="visibility" keybind="Enter" /* strings: key name */ onClick={() => open(photo())}>
                                {t("common.open")}
                            </PaperContextMenuItem>
                            <Show when={!picked().has(photo().key)}>
                                <PaperContextMenuItem icon="check_circle" onClick={() => choose(new Set([...picked(), photo().key]))}>
                                    {t("photos.select")}
                                </PaperContextMenuItem>
                            </Show>
                            <PaperContextMenuItem
                                icon="folder"
                                onClick={() => {
                                    const at = props.photos.found(photo());
                                    if (at) props.onShow(at.place, parentOf(at.entry.path), at.entry.path);
                                }}
                            >
                                {t("found.showInFolder")}
                            </PaperContextMenuItem>
                        </>
                    )}
                </Show>
                <PaperContextMenuItem icon="photo_album" onClick={() => setAdding(menuOn())}>
                    {t("albums.add")}
                </PaperContextMenuItem>
                <Show when={album()}>
                    {(of) => (
                        <PaperContextMenuItem icon="remove_circle" onClick={() => void props.photos.removeFrom(of(), menuOn())}>
                            {t("albums.remove")}
                        </PaperContextMenuItem>
                    )}
                </Show>
                <PaperContextMenuItem icon="download" onClick={() => download(menuOn())}>
                    {one() ? t("common.download") : t("common.downloadZip")}
                </PaperContextMenuItem>
                <StarItem stars={props.stars} items={starring(menuOn())} />
                <PaperSeparator />
                <PaperContextMenuItem icon="delete" danger keybind={isMac() ? "⌘⌫" : "Delete"} /* strings: key name */ onClick={() => remove(menuOn())}>
                    {t("common.moveToTrash")}
                </PaperContextMenuItem>
            </PaperContextMenu>
            <PaperContextMenu open={yearMenu.isOpen()} target={yearMenu.target()} placement={yearMenu.placement()} onClose={yearMenu.close}>
                <For each={years()}>{(year) => <PaperContextMenuItem onClick={() => grid?.goToYear(year)}>{String(year)}</PaperContextMenuItem>}</For>
            </PaperContextMenu>
            <PaperContextMenu open={albumMenu.isOpen()} target={albumMenu.target()} placement={albumMenu.placement()} onClose={albumMenu.close}>
                <PaperContextMenuHeader>{albumMenuOn()?.name}</PaperContextMenuHeader>
                <PaperContextMenuItem
                    icon="edit"
                    onClick={() => {
                        setName(albumMenuOn()?.name ?? "");
                        setRenaming(albumMenuOn());
                    }}
                >
                    {t("common.rename")}
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="delete" danger onClick={() => setDeleting(albumMenuOn())}>
                    {t("albums.delete")}
                </PaperContextMenuItem>
            </PaperContextMenu>

            <PaperContextMenu open={searchMenu.isOpen()} target={searchMenu.target()} placement={searchMenu.placement()} onClose={searchMenu.close}>
                <PaperContextMenuItem icon="search_off" onClick={() => setTurningOff(true)}>
                    {t("describe.turnOff")}
                </PaperContextMenuItem>
            </PaperContextMenu>
            <PaperModal
                open={turningOff()}
                onClose={() => setTurningOff(false)}
                title={t("describe.turnOffTitle")}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setTurningOff(false)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton
                            variant="primary"
                            autofocus
                            onClick={() => {
                                setTurningOff(false);
                                stopFinding();
                                props.described.turnOff();
                            }}
                        >
                            {t("describe.turnOffShort")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">{t("describe.turnOffNote", { size: formatBytes(MODEL_BYTES) })}</PaperText>
            </PaperModal>

            <look.Modal />
            <AddToAlbum adding={adding()} photos={props.photos} onClose={() => setAdding(null)} onAdded={() => choose(new Set())} />
            <PaperModal
                open={renaming() !== null}
                onClose={() => setRenaming(null)}
                title={t("albums.renameTitle")}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setRenaming(null)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton variant="primary" disabled={name().trim() === ""} onClick={rename}>
                            {t("common.rename")}
                        </PaperButton>
                    </>
                }
            >
                <PaperInput fullWidth autofocus aria-label={t("albums.name")} placeholder={t("albums.name")} value={name()} onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && rename()} />
            </PaperModal>
            <PaperModal
                open={deleting() !== null}
                onClose={() => setDeleting(null)}
                title={t("albums.deleteTitle", { name: shortName(deletingShown()?.name ?? "") })}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setDeleting(null)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton
                            variant="danger"
                            autofocus
                            onClick={() => {
                                const of = deleting();
                                setDeleting(null);
                                if (of) void props.photos.delete(of);
                            }}
                        >
                            {t("albums.delete")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">{t("albums.deleteNote")}</PaperText>
            </PaperModal>
        </PaperFlex>
    );
}

/** An album: its last four photos, or the last one while it has fewer. */
function AlbumCard(props: { id: string; photos: PhotosHere; onOpen: () => void; onMenu: (e: MouseEvent, album: Album) => void }) {
    const album = createMemo<Album | undefined>((last) => props.photos.albums().find(({ id }) => id === props.id) ?? last);
    const covers = createMemo(() => album()!.photos.slice(0, album()!.photos.length < 4 ? 1 : 4), [], { equals: (a, b) => a.length === b.length && a.every((photo, i) => photo === b[i]) });
    const [pictures, setPictures] = createSignal<string[]>([]);
    createEffect(
        on(covers, (photos) => {
            const gone = new AbortController();
            onCleanup(() => gone.abort());
            void Promise.allSettled(photos.map((photo) => props.photos.tiles.get(photo, gone.signal))).then((drawn) => {
                if (!gone.signal.aborted) setPictures(drawn.flatMap((one) => (one.status === "fulfilled" ? [one.value] : [])));
            });
        }),
    );
    return (
        <PaperMediaCard
            interactive
            banner={pictures()}
            bannerAlt=""
            title={album()!.name}
            subtitle={t("photos.count", { count: album()!.photos.length })}
            onClick={() => props.onOpen()}
            onContextMenu={(e: MouseEvent) => props.onMenu(e, album()!)}
        />
    );
}

/** What search by description does, before it's on. */
function Offer(props: { onTurnOn: () => void }) {
    return (
        <PaperFlex flex align="center" justify="center">
            <PaperEmptyState icon="image_search" title={t("describe.offer")} description={t("describe.offerNote", { size: formatBytes(MODEL_BYTES) })}>
                <PaperButton variant="primary" onClick={() => props.onTurnOn()}>
                    {t("describe.turnOn")}
                </PaperButton>
            </PaperEmptyState>
        </PaperFlex>
    );
}
