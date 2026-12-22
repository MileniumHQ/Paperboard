// Drive: a sidebar of the places it shows on every paired computer (each
// computer's own drive, the disks plugged into any of them, the folders
// linked on them) and of the panels that have backups, beside the files of
// the one that's open. Only the open one's view is shown; each place's view
// (its folder, choice and uploads) is kept here until the place leaves Drive.
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import {
    createPaperFileViewDropTarget,
    formatBytes,
    PaperButton,
    PaperComputerAwayPage,
    PaperContextMenu,
    PaperContextMenuHeader,
    PaperContextMenuItem,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperInterfaceGroup,
    PaperInterfaceItem,
    PaperList,
    PaperListAction,
    PaperListItem,
    PaperListLabel,
    PaperModal,
    PaperPanel,
    PaperText,
    showError,
    showToast,
    useContextMenuState,
    type PaperFileViewFiles,
} from "@mileniumhq/paperui";
import { onPanelHandoff } from "@mileniumhq/paperapi";
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import { createBackups, backupsPanel, UNREAD_BACKUPS } from "./backups";
import BackupsView from "./BackupsView";
import Browser, { MissingPlace } from "./Browser";
import { driveOn } from "./client";
import { createClipboard } from "./clipboard";
import { createDownloads } from "./downloads";
import { createDrops, trash } from "./drops";
import { elsewhere, mod } from "./keys";
import AddFiles from "./AddFiles";
import { isHandedFiles } from "./lib/handedFiles";
import LinkFolder from "./LinkFolder";
import { baseOf, OWN_PLACE, shortName, type Place } from "./lib/contract";
import { createCollections } from "./collections";
import { createPeople } from "./people";
import { createPhotoSearch } from "./photoSearch";
import { createRecognition } from "./recognition";
import { createPhotos } from "./photos";
import PhotosView from "./PhotosView";
import { createPlaces, placeIcon, placeKey, type PlacedPlace, type PlacedTransfer } from "./places";
import { createPlaceView, type PlaceView } from "./placeView";
import ProtectedView from "./ProtectedView";
import ProtectWindow, { toProtect, type ToProtect } from "./ProtectWindow";
import VersionsWindow, { type VersionsOf } from "./VersionsWindow";
import RecentsView from "./RecentsView";
import { createStars } from "./stars";
import StarredView from "./StarredView";
import { createTrash } from "./trash";
import { what } from "./drops";
import { t } from "./lang";
import TrashView from "./TrashView";
import { createUndo } from "./undo";
import { createFoundViewMode, createViewMode } from "./ViewBar";
import styles from "./Browser.module.css";

/** the entries of the sidebar that are of every computer */
const RECENTS = "recents/";
const STARRED = "starred/";
const PHOTOS = "photos/";
const TRASH = "trash/";
const PROTECTED = "protected/";

const PLACE_KEY = "drive:place";

function savedPlace(): string | null {
    try {
        return localStorage.getItem(PLACE_KEY);
    } catch (err) {
        // quiet: a page without storage opens on this computer's drive, as a new one does
        console.warn("[drive] the open place couldn't be read:", err);
        return null;
    }
}

/** What is happening in a place, when something is. */
function busyNote(uploading: number, transfers: readonly PlacedTransfer[]): string | undefined {
    if (transfers.some(({ error }) => error !== undefined)) return t("sidebar.busy.failed");
    if (uploading > 0) return t("sidebar.busy.uploading", { count: uploading });
    const count = transfers.reduce((n, transfer) => n + transfer.count, 0);
    if (count === 0) return undefined;
    const effect = transfers.every(({ effect }) => effect === transfers[0]!.effect) ? transfers[0]!.effect : "copy";
    switch (effect) {
        case "copy":
            return t("sidebar.busy.copying", { count });
        case "move":
            return t("sidebar.busy.moving", { count });
        case "zip":
            return t("sidebar.busy.packing", { count });
        case "restore":
            return t("sidebar.busy.restoring", { count });
    }
}

export default function App() {
    const places = createPlaces();
    const backups = createBackups(places);
    const [mode, setMode] = createViewMode();
    const [foundMode, setFoundMode] = createFoundViewMode();

    const undo = createUndo();
    const clipboard = createClipboard();
    const downloads = createDownloads();
    const trashState = createTrash(places);
    const stars = createStars(places);

    // a computer tells every window, once, of a disk that left it without Eject;
    // and this one, when what it asked for is done
    createEffect(
        on(
            () => places.computers().map(({ id }) => id).join("\n"),
            (ids) => {
                for (const id of ids.split("\n")) {
                    onCleanup(
                        driveOn(id).events.unplugged((disk) => {
                            const computer = places.several() ? places.computers().find((c) => c.id === id)?.name : undefined;
                            const name = shortName(disk.name);
                            showToast({ title: computer ? t("places.unpluggedFrom", { name, computer }) : t("places.unplugged", { name }), message: t("places.unpluggedNote"), icon: "usb_off", variant: "warning" });
                        }),
                    );
                    onCleanup(driveOn(id).events.arrived((arrival) => drops.arrived(arrival)));
                    onCleanup(driveOn(id).events.packed(downloads.packed));
                }
            },
        ),
    );

    const owns = createMemo(() => places.all().filter((p) => p.kind === "own"));
    const disks = createMemo(() => places.all().filter((p) => p.kind === "disk"));
    const folders = createMemo(() => places.all().filter((p) => p.kind === "folder"));
    const transfersTo = (key: string) => places.transfers().filter((transfer) => transfer.placeKey === key);

    // ---------- each place's view, kept while another is shown ----------
    const views = new Map<string, PlaceView>();
    const viewOf = (key: string) => {
        let view = views.get(key);
        if (!view) {
            view = createPlaceView(key);
            views.set(key, view);
        }
        return view;
    };
    // a place that left Drive takes its view with it: its uploads stop
    createEffect(
        on(
            () => places.all().map((p) => p.key),
            (keys) => {
                for (const [key, view] of views) {
                    if (keys.includes(key)) continue;
                    view.dispose();
                    views.delete(key);
                }
            },
        ),
    );
    // one that's gone (its disk was unplugged) takes no more files
    createEffect(
        on(
            () => places.all().filter((p) => !p.available).map((p) => p.key),
            (keys) => {
                for (const key of keys) if (views.get(key)?.uploads.jobs().length) views.get(key)!.uploads.cancel();
            },
        ),
    );
    // cancel in-flight uploads when the page is closed mid-upload; a page
    // kept to come back to (the back/forward cache, a phone switching apps)
    // keeps them
    const onPageHide = (event: PageTransitionEvent) => {
        if (event.persisted) return;
        for (const view of views.values()) view.uploads.cancel();
    };
    window.addEventListener("pagehide", onPageHide);
    onCleanup(() => {
        window.removeEventListener("pagehide", onPageHide);
        for (const view of views.values()) view.dispose();
    });
    const drops = createDrops(places, backups, viewOf, undo, clipboard);

    // ---------- what's open ----------
    const home = () => placeKey(places.here() ?? "", OWN_PLACE);
    const [chosen, setChosen] = createSignal(savedPlace() ?? home());
    const choose = (key: string) => {
        setChosen(key);
        try {
            localStorage.setItem(PLACE_KEY, key);
        } catch (err) {
            // quiet: the place still opens; only the next visit forgets it
            console.warn("[drive] the open place couldn't be saved:", err);
        }
    };
    // whether what's chosen is there: until it is known, or once it's gone (a disk
    // pulled out, a panel's last backup removed), this computer's drive is open
    const open = createMemo(() => {
        const key = chosen();
        if (key === RECENTS || key === STARRED || key === PHOTOS || key === TRASH) return key;
        if (key === PROTECTED) return places.protections().length > 0 ? key : home();
        const panelId = backupsPanel(key);
        if (panelId === null) return places.find(key) ? key : home();
        if (key === UNREAD_BACKUPS) return backups.failure() !== null && backups.panels().length === 0 ? key : home();
        return backups.find(panelId) ? key : home();
    });

    const inPhotos = () => open() === PHOTOS;
    const photos = createPhotos(places, inPhotos);
    const recognition = createRecognition(places);
    const people = createPeople(places, photos.timeline, recognition.on, inPhotos);
    const collections = createCollections(places, photos, people, recognition, stars, inPhotos);
    const photoSearch = createPhotoSearch(places, photos.timeline, collections, recognition);

    /** Goes to a folder of a place, with something in it chosen. */
    const show = (place: PlacedPlace, folder: string, path?: string) => {
        const view = viewOf(place.key);
        batch(() => {
            view.setFolder(folder);
            view.setSelection(path === undefined ? [] : [path]);
            choose(place.key);
        });
    };

    const onKeyDown = (e: KeyboardEvent) => {
        if (e.defaultPrevented || !mod(e) || e.shiftKey || e.key.toLowerCase() !== "z" || elsewhere(e.target)) return;
        e.preventDefault();
        undo.undo();
    };
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown));

    // ---------- what can be done to a place ----------
    const [protecting, setProtecting] = createSignal<ToProtect | null>(null);
    const [versionsOf, setVersionsOf] = createSignal<VersionsOf | null>(null);
    const protectingPlace = () => {
        const of = protecting();
        const place = of && places.find(of.placeKey);
        return place && place.available && !place.away ? place : null;
    };
    const openVersions = ({ path }: ToProtect) => {
        const place = protectingPlace();
        if (!place) return;
        setProtecting(null);
        setVersionsOf({ place, folder: path });
    };
    const failingNote = () => {
        const failing = places.protections().filter((one) => one.last?.error).length;
        return failing === 0 ? undefined : t("sidebar.failing", { count: failing });
    };
    const [linking, setLinking] = createSignal(false);

    async function eject(place: PlacedPlace) {
        try {
            await driveOn(place.computer).calls.eject({ id: place.id });
            showToast({ title: t("places.ejected", { name: shortName(place.name) }), icon: "eject", variant: "success" });
        } catch (err) {
            showError(t("places.ejectFailed", { name: shortName(place.name) }), err);
        }
    }

    // what ends with a place is said before it does
    const [unlinking, setUnlinking] = createSignal<PlacedPlace | null>(null);
    const unlinkingShown = createMemo<PlacedPlace | null>((last) => unlinking() ?? last, null);
    const protectedIn = (place: PlacedPlace) => places.protections().filter((one) => one.placeKey === place.key);
    const trashedIn = (place: PlacedPlace) => trashState.items().filter((item) => item.computer === place.computer && item.place === place.id);
    const stillOn = (place: PlacedPlace) => (places.several() ? t("unlink.stillOn", { computer: place.computerName }) : t("unlink.stillHere"));
    const askUnlink = (place: PlacedPlace) => {
        if (protectedIn(place).length === 0 && trashedIn(place).length === 0) return void unlink(place);
        setUnlinking(place);
    };
    async function unlink(place: PlacedPlace) {
        setUnlinking(null);
        try {
            await driveOn(place.computer).calls.unlink({ id: place.id });
            showToast({ title: t("unlink.done", { name: shortName(place.name) }), message: stillOn(place), icon: "link_off" });
        } catch (err) {
            showError(t("unlink.failed", { name: shortName(place.name) }), err);
        }
    }

    /** What ends with a place, and what stays. */
    const unlinkNote = createMemo<string>((last) => {
        const place = unlinking();
        if (!place) return last;
        const backedUp = protectedIn(place).length;
        return [
            places.several() ? t("unlink.stayOn", { computer: place.computerName }) : t("unlink.stayHere"),
            backedUp === 0 ? "" : t("unlink.stopsBackups", { count: backedUp }),
            trashedIn(place).length === 0 ? "" : t("unlink.trashStays"),
        ]
            .filter(Boolean)
            .join(" ");
    }, "");

    // files dropped on the Drop files widget: where they go is asked here
    const [adding, setAdding] = createSignal<PaperFileViewFiles | null>(null);
    onCleanup(
        onPanelHandoff((handoff) => {
            if (!isHandedFiles(handoff)) throw new Error("Drive can only add files handed to it.");
            // more dropped before the first were placed go with them
            setAdding((waiting) => (waiting ? { files: [...waiting.files, ...handoff.files], folders: [...waiting.folders, ...handoff.folders] } : handoff));
        }),
    );
    const addFiles = (place: PlacedPlace, folder: string) => {
        const files = adding();
        if (!files) return;
        setAdding(null);
        show(place, folder);
        void viewOf(place.key).upload(files, folder);
    };

    const linked = (computer: string, places: Place[]) => {
        setLinking(false);
        choose(placeKey(computer, places[0].id));
    };

    // ---------- the sidebar ----------
    // what's held over an entry opens it, at its top, and can be let go on it
    const entryDrop = createPaperFileViewDropTarget({
        onDrop: (d, key) => drops.drop(d, key),
        rule: (drag, _top, asked, key) => drops.rule(drag, key, asked),
        onHold: (_top, key) => {
            viewOf(key).setFolder("");
            choose(key);
        },
    });
    // and what's let go over the trash goes into it
    const trashDrop = createPaperFileViewDropTarget({
        rule: (drag) => {
            const from = places.find(drag.from);
            return from && from.available && !from.away ? "move" : null;
        },
        onDrop: async (d) => {
            const from = d.kind === "entries" ? places.find(d.from) : undefined;
            if (d.kind !== "entries" || !from) return;
            try {
                const { cannot } = await trash(from, d.paths, undo);
                if (cannot !== null) throw new Error(cannot);
            } catch (err) {
                showError(t("files.deleteFailed", { what: what(d.paths.map(baseOf)) }), err);
            }
        },
    });
    const menu = useContextMenuState();
    const [menuOn, setMenuOn] = createSignal<string | null>(null);
    const menuPlace = () => (menuOn() ? places.find(menuOn()!) : undefined);
    const placeMenu = (e: MouseEvent, place: PlacedPlace) => {
        if (place.away) return;
        e.preventDefault();
        setMenuOn(place.key);
        menu.openAtMouse(e);
    };

    /** What the sidebar says under a place's name. */
    const note = (place: PlacedPlace): string | undefined => {
        const on = places.several() && place.kind !== "own" ? place.computerName : undefined;
        const how = place.away ? t("sidebar.notConnected") : !place.available ? t("sidebar.notHere") : (busyNote(viewOf(place.key).uploads.jobs().length, transfersTo(place.key)) ?? (place.free === undefined ? undefined : t("sidebar.free", { size: formatBytes(place.free) })));
        return [on, how].filter(Boolean).join(" · ") || undefined;
    };
    const entry = (place: PlacedPlace) => (
        <PaperListItem
            value={place.key}
            icon={<PaperIcon symbol={placeIcon(place, places.several())} />}
            description={note(place)}
            onContextMenu={(e) => placeMenu(e, place)}
            class={entryDrop.isOver("", place.key) ? styles.dropHere : undefined}
            {...(place.away || !place.available ? {} : entryDrop.handlers("", place.key))}
        >
            {place.title}
        </PaperListItem>
    );

    return (
        <PaperPanel>
            <PaperList variant="menu" name="places" aria-label={t("sidebar.label")} value={open()} onValueChange={(value) => choose(String(value))}>
                <For each={owns()}>{entry}</For>
                <PaperListItem value={RECENTS} icon="schedule">
                    {t("sidebar.recents")}
                </PaperListItem>
                <PaperListItem value={STARRED} icon="star">
                    {t("sidebar.starred")}
                </PaperListItem>
                <PaperListItem value={PHOTOS} icon="photo_library">
                    {t("sidebar.photos")}
                </PaperListItem>
                <PaperListItem value={TRASH} icon="delete" class={trashDrop.isOver("", TRASH) ? styles.dropHere : undefined} {...trashDrop.handlers("", TRASH)}>
                    {t("sidebar.trash")}
                </PaperListItem>
                <Show when={disks().length > 0}>
                    <PaperListLabel>{t("sidebar.drives")}</PaperListLabel>
                    <For each={disks()}>{entry}</For>
                </Show>
                <PaperListLabel>{t("sidebar.folders")}</PaperListLabel>
                <For each={folders()}>{entry}</For>
                <PaperListAction icon="add" onClick={() => setLinking(true)}>
                    {t("sidebar.linkFolder")}
                </PaperListAction>
                <Show when={places.protections().length > 0 || backups.panels().length > 0 || backups.failure() !== null}>
                    <PaperListLabel>{t("sidebar.backups")}</PaperListLabel>
                    <Show when={places.protections().length > 0}>
                        <PaperListItem value={PROTECTED} icon="shield" description={failingNote()}>
                            {t("sidebar.backedUpFolders")}
                        </PaperListItem>
                    </Show>
                    <For
                        each={backups.panels()}
                        fallback={
                            <Show when={backups.failure() !== null}>
                                <PaperListItem value={UNREAD_BACKUPS} icon="cloud_off" description={t("sidebar.unreadableNote")}>
                                    {t("sidebar.unreadable")}
                                </PaperListItem>
                            </Show>
                        }
                    >
                        {(panel) => (
                            <PaperListItem value={panel.key} icon={panel.icon ? <PaperIcon src={panel.icon} /> : "settings_backup_restore"}>
                                {panel.name}
                            </PaperListItem>
                        )}
                    </For>
                </Show>
            </PaperList>

            <PaperInterfaceGroup value={open()}>
                <For each={places.all()}>
                    {(place) => (
                        <PaperInterfaceItem value={place.key} variant="full">
                            <Show when={!place.away} fallback={<PaperComputerAwayPage why={place.away!} />}>
                                {/* a folder that's gone takes its Browser with it: its preview and questions don't wait for it */}
                                <Show when={place.available} fallback={<MissingPlace place={place} onUnlink={() => askUnlink(place)} />}>
                                    <Browser
                                        place={place}
                                        view={viewOf(place.key)}
                                        transfers={transfersTo(place.key)}
                                        places={places}
                                        drops={drops}
                                        downloads={downloads}
                                        clipboard={clipboard}
                                        undo={undo}
                                        stars={stars}
                                        onShow={show}
                                        onProtect={setProtecting}
                                        onVersions={setVersionsOf}
                                        mode={mode()}
                                        onMode={setMode}
                                        foundMode={foundMode()}
                                        onFoundMode={setFoundMode}
                                        onEject={() => void eject(place)}
                                    />
                                </Show>
                            </Show>
                        </PaperInterfaceItem>
                    )}
                </For>
                <PaperInterfaceItem value={RECENTS} variant="full">
                    <RecentsView places={places} downloads={downloads} clipboard={clipboard} undo={undo} stars={stars} onShow={show} mode={foundMode()} onMode={setFoundMode} />
                </PaperInterfaceItem>
                <PaperInterfaceItem value={STARRED} variant="full">
                    <StarredView places={places} downloads={downloads} clipboard={clipboard} undo={undo} stars={stars} onShow={show} mode={foundMode()} onMode={setFoundMode} />
                </PaperInterfaceItem>
                <PaperInterfaceItem value={PHOTOS} variant="full">
                    <PhotosView photos={photos} collections={collections} people={people} recognition={recognition} search={photoSearch} places={places} downloads={downloads} undo={undo} stars={stars} onShow={show} onTrash={() => choose(TRASH)} />
                </PaperInterfaceItem>
                <PaperInterfaceItem value={TRASH} variant="full">
                    <TrashView places={places} trash={trashState} mode={mode()} onMode={setMode} />
                </PaperInterfaceItem>
                <PaperInterfaceItem value={PROTECTED} variant="full">
                    <ProtectedView places={places} onOpen={setProtecting} />
                </PaperInterfaceItem>
                <For each={backups.panels()}>
                    {(panel) => (
                        <PaperInterfaceItem value={panel.key} variant="full">
                            <BackupsView panel={panel} backups={backups} places={places} mode={mode()} onMode={setMode} />
                        </PaperInterfaceItem>
                    )}
                </For>
                <PaperInterfaceItem value={UNREAD_BACKUPS} variant="full">
                    <PaperFlex fullWidth fullHeight align="center" justify="center">
                        <PaperError fill title={t("backups.unreadable")} error={backups.failure() ?? ""} action={{ label: t("common.tryAgain"), onClick: () => void backups.reload() }} />
                    </PaperFlex>
                </PaperInterfaceItem>
            </PaperInterfaceGroup>

            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <Show when={menuPlace()}>
                    {(place) => (
                        <>
                            <PaperContextMenuHeader>{place().title}</PaperContextMenuHeader>
                            <Show when={place().available}>
                                <PaperContextMenuItem icon="shield" onClick={() => setProtecting(toProtect(place(), ""))}>
                                    {places.protectedAt(place().key, "") ? t("common.backups") : t("common.backUp")}
                                </PaperContextMenuItem>
                            </Show>
                            <Show when={place().kind === "disk"}>
                                <PaperContextMenuItem icon="eject" onClick={() => void eject(place())}>
                                    {t("common.eject")}
                                </PaperContextMenuItem>
                            </Show>
                            <Show when={place().kind === "folder"}>
                                <PaperContextMenuItem icon="link_off" onClick={() => askUnlink(place())}>
                                    {t("common.unlink")}
                                </PaperContextMenuItem>
                            </Show>
                        </>
                    )}
                </Show>
            </PaperContextMenu>

            <ProtectWindow
                of={protecting()}
                places={places}
                onClose={() => setProtecting(null)}
                onVersions={protectingPlace() ? openVersions : null}
            />
            <PaperModal
                open={unlinking() !== null}
                onClose={() => setUnlinking(null)}
                title={t("unlink.title", { name: shortName(unlinkingShown()?.name ?? "") })}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setUnlinking(null)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton variant="danger" autofocus onClick={() => unlinking() && void unlink(unlinking()!)}>
                            {t("common.unlink")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">{unlinkNote()}</PaperText>
            </PaperModal>
            <VersionsWindow of={versionsOf()} places={places} drops={drops} mode={mode()} onMode={setMode} onClose={() => setVersionsOf(null)} />
            <Taken drops={drops} />
            <AddFiles files={adding()} places={places} onClose={() => setAdding(null)} onAdd={addFiles} />
            <LinkFolder open={linking()} computer={places.find(open())?.computer ?? null} places={places} onClose={() => setLinking(false)} onLinked={linked} />
        </PaperPanel>
    );
}

/** Names already taken where something goes: both are kept, or the one that's there is replaced. */
function Taken(props: { drops: ReturnType<typeof createDrops> }) {
    // what it says stays while its window leaves
    const said = createMemo<ReturnType<typeof props.drops.question>>((last) => props.drops.question() ?? last, null);
    const names = () => said()?.names ?? [];
    return (
        <PaperModal
            open={props.drops.question() !== null}
            onClose={() => props.drops.answer(null)}
            title={names().length === 1 ? t("taken.titleNamed", { name: shortName(names()[0]) }) : t("taken.title", { count: names().length })}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={() => props.drops.answer(null)}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperButton variant="danger" onClick={() => props.drops.answer("replace")}>
                        {t("taken.replace")}
                    </PaperButton>
                    <PaperButton variant="primary" autofocus onClick={() => props.drops.answer("both")}>
                        {t("taken.keepBoth")}
                    </PaperButton>
                </>
            }
        >
            <PaperText preset="body">
                {t("taken.body", { count: names().length })}
            </PaperText>
        </PaperModal>
    );
}
