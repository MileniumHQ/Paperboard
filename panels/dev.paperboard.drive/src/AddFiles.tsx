// Where files from the Drop files widget go: a folder in any place of any
// computer. It opens in this computer's drive, and its trail goes up to
// every place, so no computer has to be chosen first.
import { batch, createEffect, createMemo, createSignal, on, Show } from "solid-js";
import {
    PaperButton,
    PaperEmptyState,
    PaperFileView,
    PaperFlex,
    PaperModal,
    PaperPageBar,
    type PaperFileViewEntry,
    type PaperFileViewFiles,
    type PaperFileViewRef,
} from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { isGoUp } from "./keys";
import styles from "./LinkFolder.module.css";
import { baseOf, joinPath, OWN_PLACE, parentOf } from "./lib/contract";
import { t } from "./lang";
import { placeIcon, placeKey, type PlacedPlace, type Places } from "./places";

export interface AddFilesProps {
    /** what waits to be added; null while nothing does */
    files: PaperFileViewFiles | null;
    places: Places;
    onClose: () => void;
    onAdd: (place: PlacedPlace, folder: string) => void;
}

/** Where the view is: every place, or a folder of one. */
type Spot = { key: string; folder: string } | null;

const spotId = (spot: Spot) => (spot ? `${spot.key}\n${spot.folder}` : "");

/** "3 files", "“Notes.txt”", "a folder and 2 files": what the files are, as one says it. */
export function whatIsAdded(files: PaperFileViewFiles): string {
    const top = files.files.filter(({ path }) => !path.includes("/")).length;
    const folders = files.folders.filter((path) => !path.includes("/")).length;
    if (folders === 0 && top === 1) return t("files.named", { name: files.files.find(({ path }) => !path.includes("/"))!.file.name });
    if (folders === 1 && top === 0) return t("files.named", { name: files.folders.find((path) => !path.includes("/"))! });
    if (top === 0) return t("addFiles.folders", { count: folders });
    if (folders === 0) return t("addFiles.files", { count: top });
    return t("addFiles.foldersAndFiles", { folders: t("addFiles.folders", { count: folders }), files: t("addFiles.files", { count: top }) });
}

export default function AddFiles(props: AddFilesProps) {
    const open = () => props.files !== null;
    const usable = (place: PlacedPlace | undefined) => place !== undefined && place.available && !place.away;
    const [spot, setSpot] = createSignal<Spot>(null);
    const [selection, setSelection] = createSignal<string[]>([]);
    const place = createMemo(() => {
        const at = spot();
        const found = at ? props.places.find(at.key) : undefined;
        return usable(found) ? found : undefined;
    });
    // what each entry shown stands for: a place at the top, a folder in one
    const targets = new Map<string, Spot>();

    const go = (to: Spot, select: string[] = []) =>
        batch(() => {
            setSpot(to);
            setSelection(select);
        });
    // each opening starts in this computer's drive, or at every place when it can't be asked
    createEffect(
        on(open, (opened) => {
            if (!opened) return;
            const here = props.places.here();
            const home = here === null ? undefined : props.places.find(placeKey(here, OWN_PLACE));
            go(usable(home) ? { key: home!.key, folder: "" } : null);
        }),
    );
    // a place that leaves while it's open (a disk pulled out) goes back to every place
    createEffect(on(place, (at) => open() && spot() !== null && !at && go(null), { defer: true }));

    async function list(asked: string): Promise<PaperFileViewEntry[]> {
        const at = asked === "" ? null : { key: asked.slice(0, asked.indexOf("\n")), folder: asked.slice(asked.indexOf("\n") + 1) };
        if (at === null) {
            return props.places
                .all()
                .filter(usable)
                .map((one) => {
                    const target = { key: one.key, folder: "" };
                    targets.set(spotId(target), target);
                    // a linked folder is a folder; a computer or a disk wears its own symbol
                    return { name: one.title, path: spotId(target), kind: "folder" as const, icon: one.kind === "folder" ? undefined : placeIcon(one, props.places.several()) };
                });
        }
        const of = props.places.find(at.key)!;
        const listed = await driveOn(of.computer).calls.list({ place: of.id, folder: at.folder });
        return listed
            .filter(({ kind }) => kind === "folder")
            .map(({ name, path, count }) => {
                const target = { key: at.key, folder: path };
                targets.set(spotId(target), target);
                return { name, path: spotId(target), kind: "folder" as const, count };
            });
    }

    // where Add puts them: the folder chosen, or else the one that's open
    const into = createMemo<Spot>(() => {
        const chosen = selection().length === 1 ? targets.get(selection()[0]!) : undefined;
        return chosen ?? spot();
    });
    const intoName = () => {
        const at = into();
        if (!at) return null;
        return at.folder === "" ? (props.places.find(at.key)?.title ?? null) : baseOf(at.folder);
    };
    const add = () => {
        const at = into();
        const to = at ? props.places.find(at.key) : undefined;
        if (!at || !usable(to)) return;
        props.onAdd(to!, at.folder);
    };

    const crumbs = () => {
        const at = spot();
        const of = place();
        return at && of ? [of.title, ...at.folder.split("/").filter(Boolean)] : [];
    };
    const selectCrumb = (index: number) => {
        const at = spot();
        if (index < 0 || !at) return go(null, at ? [spotId({ key: at.key, folder: "" })] : []);
        const parts = at.folder.split("/").filter(Boolean);
        const folder = parts.slice(0, index).join("/");
        go({ key: at.key, folder }, parts[index] ? [spotId({ key: at.key, folder: joinPath(folder, parts[index]!) })] : []);
    };
    const goUp = () => {
        const at = spot();
        if (!at) return;
        if (at.folder === "") return go(null, [spotId(at)]);
        go({ key: at.key, folder: parentOf(at.folder) }, [spotId(at)]);
    };

    let view: PaperFileViewRef | undefined;
    const label = createMemo((last: string) => (props.files ? whatIsAdded(props.files) : last), "");

    return (
        <PaperModal
            open={open()}
            onClose={props.onClose}
            title={t("addFiles.title", { what: label() })}
            size="large"
            noPadding
            footer={
                <>
                    <PaperButton variant="text" onClick={props.onClose}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperButton variant="primary" disabled={intoName() === null} onClick={add}>
                        {intoName() === null ? t("addFiles.add") : t("addFiles.addTo", { name: intoName()! })}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" fullWidth class={styles.picker}>
                <PaperPageBar dense title={t("sidebar.label")} crumbs={crumbs()} onSelectCrumb={selectCrumb} />
                <PaperFlex
                    direction="column"
                    flex
                    fullWidth
                    minHeight={0}
                    onKeyDown={(e: KeyboardEvent) => {
                        if (e.defaultPrevented || !isGoUp(e)) return;
                        e.preventDefault();
                        goUp();
                    }}
                >
                    <Show when={open()}>
                        <PaperFileView
                            aria-label={crumbs().length > 0 ? t("picker.foldersIn", { name: crumbs().at(-1)! }) : t("sidebar.label")}
                            folder={spotId(spot())}
                            list={list}
                            flat
                            selection={selection()}
                            onSelectionChange={setSelection}
                            onOpen={({ path }) => {
                                const target = targets.get(path);
                                if (target) go(target);
                            }}
                            empty={
                                spot() === null ? (
                                    <PaperEmptyState icon="cloud_off" title={t("addFiles.noPlaces")} description={t("picker.notConnected")} />
                                ) : (
                                    <PaperEmptyState icon="folder_open" title={t("picker.noFolders")} description={t("addFiles.noFoldersNote")} />
                                )
                            }
                            ref={(v) => {
                                view = v;
                                queueMicrotask(() => view?.focus());
                            }}
                        />
                    </Show>
                </PaperFlex>
            </PaperFlex>
        </PaperModal>
    );
}
