// Photos: every computer's photos on one timeline, the collections they make
// up, and a search through all of them.
import { batch, createEffect, createMemo, createSignal, For, Index, on, onCleanup, Show } from "solid-js";
import {
    createHostBars,
    formatBytes,
    createPlace,
    PaperButton,
    PaperButtonGroup,
    PaperChip,
    PaperContextMenu,
    PaperContextMenuHeader,
    PaperContextMenuItem,
    PaperEmptyState,
    PaperFlex,
    PaperInput,
    PaperList,
    PaperListItem,
    PaperLoader,
    PaperModal,
    PaperQuote,
    PaperSeparator,
    PaperText,
    cx,
    useContextMenuState,
} from "@mileniumhq/paperui";
import AddToAlbum from "./AddToAlbum";
import { driveOn } from "./client";
import { personName, sectionName, type Collection, type CollectionsHere, type SectionId } from "./collections";
import CollectionsView, { FacePicture, Offer, RecognitionFailures } from "./CollectionsView";
import type { Downloads } from "./downloads";
import { downloadFound, trashFound } from "./foundActions";
import type { FoundViewProps } from "./FoundView";
import { elsewhere, isMac, keyName, mod } from "./keys";
import { t } from "./lang";
import { parentOf, shortName } from "./lib/contract";
import { createFiles } from "./lib/files";
import { PACKAGES_BYTES } from "./lib/recognizeModels";
import type { PeopleHere, PersonHere } from "./people";
import PersonWindow from "./PersonWindow";
import PhotoGrid, { byMonth, takenText, type Heading, type PhotoGridRef } from "./PhotoGrid";
import type { Album, PhotoHere, PhotosHere } from "./photos";
import type { PhotoSearch } from "./photoSearch";
import { whereOf, type Places } from "./places";
import { createPreview } from "./preview";
import type { RecognitionHere } from "./recognition";
import { StarItem, type Stars } from "./stars";
import type { Undo } from "./undo";
import styles from "./Photos.module.css";
import bar from "./Browser.module.css";

export interface PhotosViewProps {
    photos: PhotosHere;
    collections: CollectionsHere;
    people: PeopleHere;
    recognition: RecognitionHere;
    search: PhotoSearch;
    places: Places;
    downloads: Downloads;
    undo: Undo;
    stars: Stars;
    onShow: FoundViewProps["onShow"];
    onTrash: () => void;
}

/** Copies of one photo are under what day it was taken and how many there are. */
const byCopies = (photo: PhotoHere): Heading => ({ key: `${photo.taken} ${photo.size} ${photo.width}`, name: () => takenText(photo.taken, { dateStyle: "long", timeStyle: "short" }) });

export default function PhotosView(props: PhotosViewProps) {
    const [tab, setTab] = createSignal<"timeline" | "collections">("timeline");
    const [section, setSection] = createSignal<SectionId | null>(null);
    const [openId, setOpenId] = createSignal<string | null>(null);
    // one that's deleted, or whose last photo leaves, closes
    const collection = createMemo(() => {
        const id = openId();
        return id === null ? null : props.collections.find(id);
    });
    createEffect(on(collection, (now, was) => was && !now && setOpenId(null), { defer: true }));
    const nameOf = (of: Collection) => (of.person ? personName(of.person) : of.name);
    const title = () => {
        const of = collection();
        const kind = section();
        return of ? nameOf(of) : kind ? sectionName[kind]() : "";
    };
    const isDeep = () => tab() === "collections" && (collection() !== null || section() !== null);
    const back = () => (openId() !== null ? setOpenId(null) : setSection(null));
    createPlace({ open: isDeep, title: () => shortName(title(), 36), onBack: back });

    // ---------------------------------------------------------------- finding, among all of them
    let searchInput!: HTMLInputElement;
    const [finding, setFinding] = createSignal(false);
    const find = () => {
        setFinding(true);
        queueMicrotask(() => searchInput.focus());
    };
    const stopFinding = () =>
        batch(() => {
            setFinding(false);
            props.search.setQuery("");
        });
    const searching = () => finding() && props.search.active();
    createEffect(on(props.search.query, () => grid?.toTop(), { defer: true }));
    const foundNote = () => {
        if (!searching()) return "";
        if (props.search.searching()) return t("search.searching");
        const off = props.places.off();
        return [shown().length > 0 ? t("photos.count", { count: shown().length }) : "", off.length > 0 ? t("search.off", { computers: off.join(", ") }) : ""].filter(Boolean).join(" · ");
    };
    const onFindKey = (e: KeyboardEvent) => {
        if (e.defaultPrevented || !root.isConnected || root.offsetParent === null || elsewhere(e.target) || !mod(e) || e.shiftKey || e.key.toLowerCase() !== "f") return;
        e.preventDefault();
        find();
    };
    document.addEventListener("keydown", onFindKey);
    onCleanup(() => document.removeEventListener("keydown", onFindKey));
    const recognitionMenu = useContextMenuState();
    const [turningOff, setTurningOff] = createSignal(false);

    const shown = () => (searching() ? props.search.found() : tab() === "timeline" ? props.photos.timeline() : (collection()?.photos ?? []));
    const inCollections = () => tab() === "collections" && !collection() && !searching();
    const heading = () => {
        if (searching()) return props.search.byDate() ? byMonth : undefined;
        if (tab() === "timeline" || !collection()?.ordered) return byMonth;
        return collection()!.id === "copies" ? byCopies : undefined;
    };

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
    createEffect(on([tab, openId, searching, props.search.query], () => choose(new Set()), { defer: true }));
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
        else if (isDeep()) back();
        else return;
        e.preventDefault();
    };
    // what was pressed leaves with its view, and the keys go on in the next one
    createEffect(on([section, openId, finding, selecting], () => document.activeElement === document.body && root.focus({ preventScroll: true }), { defer: true }));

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
    const detailsOf = (photo: PhotoHere) => {
        const city = props.collections.cityOf(photo);
        const who = props.people.shown().filter(({ name, faces }) => name !== "" && faces.has(photo.key)).map(({ name }) => name);
        return [
            ...(city ? [{ label: t("photos.place"), value: [city.name, city.region].filter((name, i) => name && (i === 0 || name !== city.name)).join(", ") }] : []),
            ...(who.length > 0 ? [{ label: t("people.label"), value: who.join(", ") }] : []),
            ...(photo.camera ? [{ label: t("photos.camera"), value: photo.camera }] : []),
        ];
    };
    let looking = "";
    const open = (photo: PhotoHere) => {
        const one = props.photos.found(photo);
        if (!one) return;
        looking = photo.key;
        let reads = files.get(one.place.key);
        if (!reads) files.set(one.place.key, (reads = createFiles(driveOn(one.place.computer).calls, one.place.id)));
        look.open(one.entry, reads, whereOf(one.place, one.entry.path), [
            { label: t("photos.taken"), value: takenText(photo.taken, { dateStyle: "medium", timeStyle: "short" }) },
            ...detailsOf(photo),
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
    const ofMenu = useContextMenuState();
    /** the album or person whose menu is open */
    const [ofMenuOn, setOfMenuOn] = createSignal<Collection | null>(null);
    const hasMenu = (of: Collection | null) => !!of && (!!of.album || !!of.person);

    // ---------------------------------------------------------------- who someone is
    const [naming, setNaming] = createSignal<PersonHere | null>(null);
    const [showingHidden, setShowingHidden] = createSignal(false);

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
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0} ref={(el: HTMLDivElement) => (root = el)} class={cx(bar.app, styles.photos)} tabIndex={-1} onKeyDown={onEscape}>
            <PaperFlex direction="row" align="center" gap="half" class={cx(bar.bar, styles.bar)}>
                <Show
                    when={selecting()}
                    fallback={
                        <Show
                            when={finding()}
                            fallback={
                                <>
                                    <Show
                                        when={isDeep()}
                                        fallback={
                                            <PaperButtonGroup size="small" aria-label={t("viewBar.view")}>
                                                <PaperButton aria-pressed={tab() === "timeline"} onClick={() => setTab("timeline")}>
                                                    {t("photos.all")}
                                                </PaperButton>
                                                <PaperButton aria-pressed={tab() === "collections"} onClick={() => setTab("collections")}>
                                                    {t("collections.label")}
                                                </PaperButton>
                                            </PaperButtonGroup>
                                        }
                                    >
                                        <Show when={!hostBars()}>
                                            <PaperButton icon variant="text" size="small" aria-label={t("viewBar.up")} title={t("viewBar.up")} onClick={back}>
                                                chevron_left
                                            </PaperButton>
                                            <Show when={collection()?.person?.name !== ""}>
                                                <PaperText preset="label" truncate>
                                                    {title()}
                                                </PaperText>
                                            </Show>
                                        </Show>
                                        <Show when={collection()?.person?.name === "" && collection()!.person}>
                                            {(who) => (
                                                <PaperButton size="small" onClick={() => setNaming(who())}>
                                                    {t("people.addName")}
                                                </PaperButton>
                                            )}
                                        </Show>
                                    </Show>
                                    <span class={styles.space} />
                                    <PaperButton icon variant="text" size="small" aria-label={t("photos.search")} title={t("photos.searchWithKey", { key: keyName("F") })} onClick={find}>
                                        search
                                    </PaperButton>
                                    <Show when={!inCollections() && heading() === byMonth && years().length > 1}>
                                        <PaperButton icon variant="text" size="small" aria-label={t("photos.goToYear")} title={t("photos.goToYear")} aria-haspopup="menu" onClick={(e) => yearMenu.openBelow(e.currentTarget, { align: "right" })}>
                                            calendar_month
                                        </PaperButton>
                                    </Show>
                                    <Show when={hasMenu(collection())}>
                                        <PaperButton
                                            icon
                                            variant="text"
                                            size="small"
                                            aria-label={t("collections.options")}
                                            title={t("collections.options")}
                                            aria-haspopup="menu"
                                            onClick={(e) => {
                                                setOfMenuOn(collection());
                                                ofMenu.openBelow(e.currentTarget, { align: "right" });
                                            }}
                                        >
                                            more_horiz
                                        </PaperButton>
                                    </Show>
                                    <Show when={collection()?.id === "copies"}>
                                        <PaperButton variant="text" size="small" onClick={() => choose(new Set(props.collections.extraCopies().map(({ key }) => key)))}>
                                            {t("collections.selectExtra")}
                                        </PaperButton>
                                    </Show>
                                    <Show when={inCollections() && props.recognition.on()}>
                                        <PaperButton icon variant="text" size="small" aria-label={t("recognize.options")} title={t("recognize.options")} aria-haspopup="menu" onClick={(e) => recognitionMenu.openBelow(e.currentTarget, { align: "right" })}>
                                            more_horiz
                                        </PaperButton>
                                    </Show>
                                    <Show when={!inCollections() && shown().length > 0}>
                                        <PaperButton variant="text" size="small" onClick={() => setSelecting(true)}>
                                            {t("photos.select")}
                                        </PaperButton>
                                    </Show>
                                </>
                            }
                        >
                            <PaperInput
                                ref={(el) => (searchInput = el)}
                                size="small"
                                icon="search"
                                fullWidth
                                aria-label={t("photos.search")}
                                placeholder={props.recognition.on() ? t("photos.searchHintAll") : t("photos.searchHint")}
                                value={props.search.query()}
                                onInput={(e) => props.search.setQuery(e.currentTarget.value)}
                                onKeyDown={(e) => {
                                    // down from the field, into what was found
                                    if (e.key !== "ArrowDown" || shown().length === 0) return;
                                    e.preventDefault();
                                    grid?.focus();
                                }}
                            />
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
            <Show when={finding() && !selecting()}>
                <Show when={props.search.suggestions().length > 0}>
                    <div class={styles.ideas} role="group" aria-label={t("photos.ideas")}>
                        <Index each={props.search.suggestions()}>
                            {(idea) => (
                                <PaperChip
                                    icon={idea().icon}
                                    onClick={() => {
                                        props.search.setQuery(`${idea().text} `);
                                        searchInput.focus();
                                    }}
                                >
                                    {idea().text}
                                </PaperChip>
                            )}
                        </Index>
                    </div>
                </Show>
                <Show when={searching() && (foundNote() || props.recognition.progress())}>
                    <PaperFlex direction="row" align="center" gap="half" class={cx(bar.scope, styles.note)}>
                        <PaperText preset="caption" color="text-muted" role="status">
                            {foundNote()}
                        </PaperText>
                        <PaperFlex flex />
                        <PaperText preset="caption" color="text-muted">
                            {props.recognition.progress()?.text}
                        </PaperText>
                    </PaperFlex>
                </Show>
                <Show when={props.recognition.failed().length + props.search.unasked().length > 0}>
                    <PaperFlex fullWidth class={styles.notice}>
                        <RecognitionFailures recognition={props.recognition} more={props.search.unasked()} />
                    </PaperFlex>
                </Show>
                <Show when={props.search.onlyNames()}>
                    <PaperFlex fullWidth class={styles.notice}>
                        <Offer onTurnOn={props.recognition.turnOn} />
                    </PaperFlex>
                </Show>
            </Show>
            <Show when={props.photos.failed().length > 0}>
                <PaperFlex fullWidth class={styles.notice}>
                    <PaperQuote variant="warning" icon="cloud_off" title={t("photos.failed")}>
                        <PaperFlex direction="column" gap="half">
                            <For each={props.photos.failed()}>{({ why }) => <PaperText preset="body">{why}</PaperText>}</For>
                        </PaperFlex>
                    </PaperQuote>
                </PaperFlex>
            </Show>
            <PaperFlex direction="column" flex minHeight={0}>
                    <Show
                        when={!inCollections()}
                        fallback={
                            <Show
                                when={props.photos.timeline().length > 0}
                                fallback={<Nothing looking={props.photos.looking()} />}
                            >
                                <CollectionsView
                                    collections={props.collections}
                                    recognition={props.recognition}
                                    photos={props.photos}
                                    section={section()}
                                    onSection={setSection}
                                    onOpen={setOpenId}
                                    onMenu={(e, of) => {
                                        if (!hasMenu(of)) return;
                                        e.preventDefault();
                                        setOfMenuOn(of);
                                        ofMenu.openAtMouse(e);
                                    }}
                                    onTrash={props.onTrash}
                                />
                            </Show>
                        }
                    >
                        <Show
                            when={shown().length > 0}
                            fallback={
                                <Show when={searching()} fallback={<Nothing looking={props.photos.looking()} />}>
                                    <PaperFlex flex align="center" justify="center">
                                        <Show when={!props.search.searching()} fallback={<PaperLoader loaderStatus="indeterminate" delay={300} />}>
                                            <PaperEmptyState icon="image_search" title={t("photos.none")} description={props.recognition.progress() ? t("photos.noneYet") : t("photos.noneNote")} />
                                        </Show>
                                    </PaperFlex>
                                </Show>
                            }
                        >
                            <Show when={searching() ? "found" : (tab() === "timeline" ? "timeline" : openId())} keyed>
                                <PhotoGrid
                                    ref={(made) => (grid = made)}
                                    label={title() || t("sidebar.photos")}
                                    photos={shown()}
                                    heading={heading()}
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
                <Show when={!searching() && collection()?.album}>
                    {(of) => (
                        <PaperContextMenuItem icon="remove_circle" onClick={() => void props.photos.removeFrom(of(), menuOn())}>
                            {t("albums.remove")}
                        </PaperContextMenuItem>
                    )}
                </Show>
                <Show when={!searching() && collection()?.person?.name ? collection()!.person : null}>
                    {(who) => (
                        <PaperContextMenuItem icon="person_remove" onClick={() => void props.people.notThem(who(), menuOn())}>
                            {t("people.notThem", { name: who().name })}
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
            <PaperContextMenu open={ofMenu.isOpen()} target={ofMenu.target()} placement={ofMenu.placement()} onClose={ofMenu.close}>
                <Show when={ofMenuOn()}>{(of) => <PaperContextMenuHeader>{nameOf(of())}</PaperContextMenuHeader>}</Show>
                <Show when={ofMenuOn()?.album}>
                    {(of) => (
                        <>
                            <PaperContextMenuItem
                                icon="edit"
                                onClick={() => {
                                    setName(of().name);
                                    setRenaming(of());
                                }}
                            >
                                {t("common.rename")}
                            </PaperContextMenuItem>
                            <PaperContextMenuItem icon="delete" danger onClick={() => setDeleting(of())}>
                                {t("albums.delete")}
                            </PaperContextMenuItem>
                        </>
                    )}
                </Show>
                <Show when={ofMenuOn()?.person}>
                    {(who) => (
                        <>
                            <PaperContextMenuItem icon="edit" onClick={() => setNaming(who())}>
                                {who().name === "" ? t("people.addName") : t("common.rename")}
                            </PaperContextMenuItem>
                            <Show when={who().name !== ""}>
                                <PaperContextMenuItem icon="label_off" onClick={() => props.people.unname(who())}>
                                    {t("people.unname")}
                                </PaperContextMenuItem>
                            </Show>
                            <PaperContextMenuItem icon="visibility_off" onClick={() => props.people.hide(who(), true)}>
                                {t("people.hide")}
                            </PaperContextMenuItem>
                        </>
                    )}
                </Show>
            </PaperContextMenu>

            <PaperContextMenu open={recognitionMenu.isOpen()} target={recognitionMenu.target()} placement={recognitionMenu.placement()} onClose={recognitionMenu.close}>
                <Show when={props.people.hidden().length > 0}>
                    <PaperContextMenuItem icon="visibility_off" onClick={() => setShowingHidden(true)}>
                        {t("people.hiddenItem")}
                    </PaperContextMenuItem>
                </Show>
                <PaperContextMenuItem icon="no_photography" onClick={() => setTurningOff(true)}>
                    {t("recognize.turnOff")}
                </PaperContextMenuItem>
            </PaperContextMenu>
            <PersonWindow who={naming()} people={props.people} photos={props.photos} onClose={() => setNaming(null)} />
            <PaperModal open={showingHidden() && props.people.hidden().length > 0} onClose={() => setShowingHidden(false)} title={t("people.hiddenTitle")} size="small">
                <PaperList selectable={false} standalone fullWidth aria-label={t("people.hiddenTitle")}>
                    <For each={props.people.hidden()}>
                        {(who) => (
                            <PaperListItem
                                value={who.id}
                                icon={<FacePicture small person={who} photos={props.photos} />}
                                description={t("photos.count", { count: who.photos.length })}
                                actions={
                                    <PaperButton size="small" onClick={() => props.people.hide(who, false)}>
                                        {t("people.show")}
                                    </PaperButton>
                                }
                            >
                                {personName(who)}
                            </PaperListItem>
                        )}
                    </For>
                </PaperList>
            </PaperModal>
            <PaperModal
                open={turningOff()}
                onClose={() => setTurningOff(false)}
                title={t("recognize.turnOffTitle")}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setTurningOff(false)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton
                            variant="danger"
                            autofocus
                            onClick={() => {
                                setTurningOff(false);
                                props.recognition.turnOff();
                            }}
                        >
                            {t("recognize.turnOffShort")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">{t("recognize.turnOffNote", { size: formatBytes(PACKAGES_BYTES) })}</PaperText>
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

/** No photos, or none found yet. */
function Nothing(props: { looking: boolean }) {
    return (
        <PaperFlex flex align="center" justify="center">
            <Show when={!props.looking} fallback={<PaperLoader loaderStatus="indeterminate" delay={300} label={t("photos.looking")} />}>
                <PaperEmptyState icon="photo_library" title={t("photos.empty")} description={t("photos.emptyNote")} />
            </Show>
        </PaperFlex>
    );
}
