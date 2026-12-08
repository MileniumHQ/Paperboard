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
    PaperMenu,
    PaperMenuAction,
    PaperMenuItem,
    PaperMenuLabel,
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
import { createPlaces, placeKey, type PlacedPlace, type PlacedTransfer } from "./places";
import { createPlaceView, type PlaceView } from "./placeView";
import ProtectedView from "./ProtectedView";
import ProtectWindow, { toProtect, type ToProtect } from "./ProtectWindow";
import VersionsWindow, { type VersionsOf } from "./VersionsWindow";
import RecentsView from "./RecentsView";
import { createStars } from "./stars";
import StarredView from "./StarredView";
import { createTrash } from "./trash";
import { VERBS } from "./Transfers";
import TrashView from "./TrashView";
import { createUndo } from "./undo";
import { createFoundViewMode, createViewMode } from "./ViewBar";
import styles from "./Browser.module.css";

/** the entries of the sidebar that are of every computer */
const RECENTS = "recents/";
const STARRED = "starred/";
const TRASH = "trash/";
const PROTECTED = "protected/";

const PLACE_KEY = "drive:place";

const ICONS: Record<Place["kind"], string> = { own: "home_storage", disk: "hard_drive", folder: "folder" };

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
    if (transfers.some(({ error }) => error !== undefined)) return "Something didn't finish";
    if (uploading > 0) return uploading === 1 ? "Uploading 1 file" : `Uploading ${uploading} files`;
    const count = transfers.reduce((n, transfer) => n + transfer.count, 0);
    if (count === 0) return undefined;
    const verb = transfers.every(({ effect }) => effect === transfers[0]!.effect) ? VERBS[transfers[0]!.effect] : "Copying";
    return count === 1 ? `${verb} 1 item` : `${verb} ${count} items`;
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
                            showToast({ title: `“${shortName(disk.name)}” was unplugged${computer ? ` from ${computer}` : ""}`, message: "Eject a disk before you pull it out, so nothing is lost.", icon: "usb_off", variant: "warning" });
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
        if (key === RECENTS || key === STARRED || key === TRASH) return key;
        if (key === PROTECTED) return places.protections().length > 0 ? key : home();
        const panelId = backupsPanel(key);
        if (panelId === null) return places.find(key) ? key : home();
        if (key === UNREAD_BACKUPS) return backups.failure() !== null && backups.panels().length === 0 ? key : home();
        return backups.find(panelId) ? key : home();
    });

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
        return failing === 0 ? undefined : failing === 1 ? "1 couldn't be backed up" : `${failing} couldn't be backed up`;
    };
    const [linking, setLinking] = createSignal(false);

    async function eject(place: PlacedPlace) {
        try {
            await driveOn(place.computer).calls.eject({ id: place.id });
            showToast({ title: `“${shortName(place.name)}” can be unplugged`, icon: "eject", variant: "success" });
        } catch (err) {
            showError(`Couldn't eject “${shortName(place.name)}”`, err);
        }
    }

    // what ends with a place is said before it does
    const [unlinking, setUnlinking] = createSignal<PlacedPlace | null>(null);
    const unlinkingShown = createMemo<PlacedPlace | null>((last) => unlinking() ?? last, null);
    const protectedIn = (place: PlacedPlace) => places.protections().filter((one) => one.placeKey === place.key);
    const trashedIn = (place: PlacedPlace) => trashState.items().filter((item) => item.computer === place.computer && item.place === place.id);
    const stillOn = (place: PlacedPlace) => (places.several() ? `Its files are still on ${place.computerName}.` : "Its files are still on this computer.");
    const askUnlink = (place: PlacedPlace) => {
        if (protectedIn(place).length === 0 && trashedIn(place).length === 0) return void unlink(place);
        setUnlinking(place);
    };
    async function unlink(place: PlacedPlace) {
        setUnlinking(null);
        try {
            await driveOn(place.computer).calls.unlink({ id: place.id });
            showToast({ title: `Unlinked “${shortName(place.name)}”`, message: stillOn(place), icon: "link_off" });
        } catch (err) {
            showError(`Couldn't unlink “${shortName(place.name)}”`, err);
        }
    }

    /** What ends with a place, and what stays. */
    const unlinkNote = createMemo<string>((last) => {
        const place = unlinking();
        if (!place) return last;
        const backedUp = protectedIn(place).length;
        return [
            places.several() ? `Its files stay on ${place.computerName}.` : "Its files stay on this computer.",
            backedUp === 0 ? "" : `${backedUp === 1 ? "1 folder in it stops" : `${backedUp} folders in it stop`} being backed up. The backups made so far are kept.`,
            trashedIn(place).length === 0 ? "" : "What is in its trash stays in a hidden folder there, and shows when you link it again.",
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
                showError(d.paths.length === 1 ? `Couldn't delete “${shortName(baseOf(d.paths[0]))}”` : `Couldn't delete ${d.paths.length} items`, err);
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
        const how = place.away ? "Not connected" : !place.available ? "Not here right now" : (busyNote(viewOf(place.key).uploads.jobs().length, transfersTo(place.key)) ?? (place.free === undefined ? undefined : `${formatBytes(place.free)} free`));
        return [on, how].filter(Boolean).join(" · ") || undefined;
    };
    const entry = (place: PlacedPlace) => (
        <PaperMenuItem
            value={place.key}
            icon={place.kind === "own" && places.several() ? place.computerIcon : ICONS[place.kind]}
            description={note(place)}
            onContextMenu={(e) => placeMenu(e, place)}
            class={entryDrop.isOver("", place.key) ? styles.dropHere : undefined}
            {...(place.away || !place.available ? {} : entryDrop.handlers("", place.key))}
        >
            {place.title}
        </PaperMenuItem>
    );

    return (
        <PaperPanel>
            <PaperMenu name="places" aria-label="Places" value={open()} onValueChange={(value) => choose(String(value))}>
                <For each={owns()}>{entry}</For>
                <PaperMenuItem value={RECENTS} icon="schedule">
                    Recents
                </PaperMenuItem>
                <PaperMenuItem value={STARRED} icon="star">
                    Starred
                </PaperMenuItem>
                <PaperMenuItem value={TRASH} icon="delete" class={trashDrop.isOver("", TRASH) ? styles.dropHere : undefined} {...trashDrop.handlers("", TRASH)}>
                    Trash
                </PaperMenuItem>
                <Show when={disks().length > 0}>
                    <PaperMenuLabel>Drives</PaperMenuLabel>
                    <For each={disks()}>{entry}</For>
                </Show>
                <PaperMenuLabel>Folders</PaperMenuLabel>
                <For each={folders()}>{entry}</For>
                <PaperMenuAction icon="add" onClick={() => setLinking(true)}>
                    Link a folder
                </PaperMenuAction>
                <Show when={places.protections().length > 0 || backups.panels().length > 0 || backups.failure() !== null}>
                    <PaperMenuLabel>Backups</PaperMenuLabel>
                    <Show when={places.protections().length > 0}>
                        <PaperMenuItem value={PROTECTED} icon="shield" description={failingNote()}>
                            Backed Up Folders
                        </PaperMenuItem>
                    </Show>
                    <For
                        each={backups.panels()}
                        fallback={
                            <Show when={backups.failure() !== null}>
                                <PaperMenuItem value={UNREAD_BACKUPS} icon="cloud_off" description="Open to see why">
                                    Can't be read
                                </PaperMenuItem>
                            </Show>
                        }
                    >
                        {(panel) => (
                            <PaperMenuItem value={panel.key} icon={panel.icon ? <PaperIcon src={panel.icon} /> : "settings_backup_restore"}>
                                {panel.name}
                            </PaperMenuItem>
                        )}
                    </For>
                </Show>
            </PaperMenu>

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
                        <PaperError fill title="Backups can't be read" error={backups.failure() ?? ""} action={{ label: "Try again", onClick: () => void backups.reload() }} />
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
                                    {places.protectedAt(place().key, "") ? "Backups…" : "Back Up…"}
                                </PaperContextMenuItem>
                            </Show>
                            <Show when={place().kind === "disk"}>
                                <PaperContextMenuItem icon="eject" onClick={() => void eject(place())}>
                                    Eject
                                </PaperContextMenuItem>
                            </Show>
                            <Show when={place().kind === "folder"}>
                                <PaperContextMenuItem icon="link_off" onClick={() => askUnlink(place())}>
                                    Unlink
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
                title={`Unlink “${shortName(unlinkingShown()?.name ?? "")}”?`}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setUnlinking(null)}>
                            Cancel
                        </PaperButton>
                        <PaperButton variant="danger" autofocus onClick={() => unlinking() && void unlink(unlinking()!)}>
                            Unlink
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
            title={names().length === 1 ? `“${shortName(names()[0])}” is already there` : `${names().length} items are already there`}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={() => props.drops.answer(null)}>
                        Cancel
                    </PaperButton>
                    <PaperButton variant="danger" onClick={() => props.drops.answer("replace")}>
                        Replace
                    </PaperButton>
                    <PaperButton variant="primary" autofocus onClick={() => props.drops.answer("both")}>
                        Keep Both
                    </PaperButton>
                </>
            }
        >
            <PaperText preset="body">
                {names().length === 1
                    ? "Keep both, and the one you're adding gets a number after its name, or replace the one that's there."
                    : "Keep both, and the ones you're adding get a number after their names, or replace the ones that are there."}
            </PaperText>
        </PaperModal>
    );
}
