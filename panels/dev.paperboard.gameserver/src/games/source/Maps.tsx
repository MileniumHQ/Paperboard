import { createMemo, createSignal, For, Show } from "solid-js";
import {
    PaperAvatar,
    PaperButton,
    PaperChip,
    PaperEmptyState,
    PaperError,
    PaperFlex,
    PaperList,
    PaperListItem,
    PaperModal,
    PaperPageHeader,
    PaperQuote,
    PaperText,
    createRead,
    showError,
} from "@mileniumhq/paperui";
import { useServer } from "../../lib/server";
import { errorMessage } from "../../lib/failure";
import { mapMode, type SourceGameSpec, type SourceMapCycle } from "./index";
import MapCards, { MapPicturesCredit, MapPicturesFailure, mapChoices, mapNames, type MapChoice } from "./MapCards";
import { createMapPictures } from "./useMapPictures";
import { workshopChoice } from "./useWorkshopMaps";
import WorkshopPane from "./WorkshopPane";
import PictureAvatar from "../../components/PictureAvatar";
import { canonicalMap, workshopId, workshopName, type SourceWorkshopHit, type SourceWorkshopMap } from "./workshop";
import { t } from "../../lang";

// The maps a server plays through, in order. The server reads a map cycle
// file; until the rotation is edited here that is the game's own or one the
// user wrote, which this page shows and never changes. Editing makes the
// rotation Paperboard's, written to a file of its own that the server is
// pointed at (games/source/mapcycle.ts).
export default function SourceMaps(props: { spec: SourceGameSpec; active: boolean }) {
    const { calls, serverLevel, serverStatus, onChanged } = useServer();
    // read while the tab is open, and again as the server starts or stops
    const cycle = createRead((): Promise<SourceMapCycle> => calls.sourceMapCycle(), {
        source: () => props.active && serverStatus(),
        changed: onChanged,
        message: errorMessage,
    });
    const view = cycle.value;
    const [working, setWorking] = createSignal(false);
    const [notice, setNotice] = createSignal("");
    const [resetting, setResetting] = createSignal(false);
    const [adding, setAdding] = createSignal(false);
    const [source, setSource] = createSignal<"server" | "workshop">("server");
    const [joined, setJoined] = createSignal("");
    const [removingWorkshop, setRemovingWorkshop] = createSignal<SourceWorkshopMap | null>(null);
    // the map stays named while its dialog closes
    const shownRemoving = createMemo<SourceWorkshopMap | null>((prev) => removingWorkshop() ?? prev, null);
    const pictures = createMapPictures(props.spec);

    /** Sets the rotation, or hands it back to the game's file with null. `title` names what failed. */
    const save = async (maps: string[] | null, title: string) => {
        setWorking(true);
        setNotice("");
        try {
            // a save's answer wins over a read sent before it
            // a list changed in another window meanwhile isn't written over
            cycle.set(await calls.sourceMapCycleSet({ maps, ...(maps ? { from: view()!.custom ? [...view()!.maps] : null } : {}) }));
            return true;
        } catch (err) {
            showError(title, errorMessage(err));
            // whatever did land is what the page shows
            await cycle.reload();
        } finally {
            setWorking(false);
        }
        return false;
    };

    const label = (name: string) => mapMode(props.spec, name);
    const installed = createMemo(() => new Set(view()?.installed ?? []));
    /** the Steam Workshop map a name is, if this server has it */
    const workshopMap = (name: string) => view()?.workshop.find((m) => workshopName(m.id) === canonicalMap(name));
    /** a map as the screens name it */
    const choiceOf = (name: string): MapChoice => { const map = workshopMap(name); return map ? workshopChoice(map) : mapChoices(props.spec, [name])[0]!; };
    const addable = createMemo(() => (view()?.installed ?? []).filter((name) => !view()!.maps.includes(name)));
    const choices = createMemo(() => addable().map(choiceOf));
    /** what a person calls a map: its Workshop title or real name, else its file name */
    const titleOf = (name: string) => mapNames(choiceOf(name), pictures).title;
    const editable = () => !!view() && !view()!.overriddenBy;

    const add = (name: string) => {
        if (name) void save([...view()!.maps, name], t("games.source.maps.addFailed", { map: titleOf(name) }));
    };
    const remove = (name: string) => {
        const maps = view()!.maps.filter((m) => m !== name);
        if (maps.length === 0) showError(t("games.source.maps.removeFailed", { map: titleOf(name) }), t("games.source.maps.lastMap"));
        else void save(maps, t("games.source.maps.removeFailed", { map: titleOf(name) }));
    };
    /** A Workshop map chosen in the search: added to the server, then to the rotation. */
    const addFromWorkshop = async (hit: SourceWorkshopHit) => {
        setWorking(true);
        try {
            await calls.sourceWorkshopAdd({ id: hit.id });
        } catch (err) {
            showError(t("games.source.maps.addFailed", { map: hit.title }), errorMessage(err));
            setWorking(false);
            return;
        }
        setWorking(false);
        const name = workshopName(hit.id);
        if (view()!.maps.includes(name)) showError(t("games.source.maps.addFailed", { map: hit.title }), t("games.source.maps.inRotationAlready"));
        else if (await save([...view()!.maps, name], t("games.source.maps.addToRotationFailed", { map: hit.title }))) setJoined(t("games.source.maps.joined", { map: hit.title }));
    };
    const move = (name: string, by: number) => {
        const maps = [...view()!.maps];
        const from = maps.indexOf(name);
        maps.splice(from + by, 0, ...maps.splice(from, 1));
        void save(maps, t("games.source.maps.moveFailed", { map: titleOf(name) }));
    };

    /** Makes the file's rotation Paperboard's, leaving out what the server couldn't play anyway. */
    const takeOver = async () => {
        const current = view()!;
        const missing = [...new Set(current.maps.filter((name) => !installed().has(name)))];
        const maps = [...new Set(current.maps.filter((name) => installed().has(name)))];
        const repeated = current.maps.length - missing.length - maps.length;
        const left = [
            missing.length > 0 ? t("games.source.maps.leftOutMissing", { count: missing.length, maps: missing.join(", ") }) : "",
            repeated > 0 ? t("games.source.maps.leftOutRepeated", { count: repeated }) : "",
        ].filter(Boolean).join(" ");
        if (await save(maps, t("games.source.maps.changeFailed")) && left) setNotice(left);
    };
    /** Takes a Steam Workshop map off the server; the server says when it can't. */
    const removeWorkshop = async (map: SourceWorkshopMap) => {
        setWorking(true);
        try {
            await calls.sourceWorkshopRemove({ id: map.id });
            setRemovingWorkshop(null);
            await cycle.reload();
        } catch (err) {
            // the dialog stays open
            showError(t("games.source.maps.removeFailed", { map: map.title }), errorMessage(err));
        } finally {
            setWorking(false);
        }
    };
    const reset = async () => {
        if (await save(null, t("games.source.maps.resetFailed"))) setResetting(false);
    };

    return (
        <>
            <PaperPageHeader icon="map" title={t("games.shared.tabs.maps")}>
                <Show when={view()?.custom}>
                    <PaperButton variant="outline" disabled={working() || !editable()} onClick={() => setResetting(true)}>{t("games.source.maps.useGameCycle")}</PaperButton>
                    <PaperButton variant="primary" disabled={working() || !editable() || (addable().length === 0 && !props.spec.workshop)} onClick={() => { setJoined(""); setAdding(true); }}>{t("games.source.maps.addMaps")}</PaperButton>
                </Show>
                <Show when={view() && !view()!.custom}>
                    <PaperButton variant="primary" disabled={working() || !editable() || view()!.maps.length === 0} onClick={() => void takeOver()}>{t("games.source.maps.editRotation")}</PaperButton>
                </Show>
            </PaperPageHeader>

            {/* above the rotation as it was read before, or in its place */}
            <Show when={cycle.error()}>
                {(err) => (
                    <PaperError
                        fill={!view()}
                        title={t("games.source.maps.loadFailed")}
                        error={err()}
                        action={{ label: t("games.shared.tryAgain"), disabled: cycle.loading(), onClick: () => void cycle.reload() }}
                    />
                )}
            </Show>
            <Show when={view()}>
                {(current) => (
                    <PaperFlex direction="column" gap="full">
                        <Show when={current().overriddenBy}>
                            {(file) => (
                                <PaperQuote variant="warning" icon="info" title={t("games.source.maps.overriddenTitle")}>
                                    {t("games.source.maps.overriddenBody", { file: file() })}
                                </PaperQuote>
                            )}
                        </Show>
                        <MapPicturesFailure pictures={pictures} />
                        <Show when={notice()}>
                            <PaperQuote variant="warning" icon="info" title={t("games.source.maps.fromFileTitle")} onDismiss={() => setNotice("")}>
                                {notice()}
                            </PaperQuote>
                        </Show>

                        <Show
                            when={current().maps.length > 0}
                            fallback={
                                <PaperEmptyState icon="map" title={t("games.source.maps.emptyTitle")}>
                                    {current().file ? t("games.source.maps.listsNoMaps", { file: current().file! }) : t("games.source.maps.editAfterInstall")}
                                </PaperEmptyState>
                            }
                        >
                            <PaperList
                                name="source-map-cycle"
                                value=""
                                standalone
                                reorderable={current().custom && editable() && !working()}
                                onReorder={(order) => void save(order.map(String), t("games.source.maps.reorderFailed"))}
                            >
                                <For each={current().maps}>
                                    {(name, index) => {
                                        const names = () => mapNames(choiceOf(name), pictures);
                                        return (
                                            <PaperListItem
                                                value={name}
                                                icon={workshopId(name)
                                                    ? <PictureAvatar from="steam-workshop" size="large" shape="square" url={workshopMap(name)?.previewImageUrl} alt={names().title} fallbackIcon="map" />
                                                    : <PaperAvatar size="large" shape="square" src={pictures.of(name)} alt={names().title} fallbackIcon="map" />}
                                                description={[names().file, !installed().has(name) ? t("games.source.maps.notInstalled") : workshopId(name) ? t("games.source.workshop.group") : label(name), serverLevel() !== null && canonicalMap(serverLevel()!) === name ? t("games.source.maps.playingNow") : undefined].filter(Boolean).join(" · ")}
                                                actions={
                                                    <Show when={current().custom && editable()}>
                                                        <PaperFlex direction="row" gap="onefourth" align="center">
                                                            <PaperButton size="tiny" icon aria-label={t("games.source.maps.moveUp", { map: names().title })} disabled={working() || index() === 0} onClick={() => move(name, -1)}>arrow_upward</PaperButton>
                                                            <PaperButton size="tiny" icon aria-label={t("games.source.maps.moveDown", { map: names().title })} disabled={working() || index() === current().maps.length - 1} onClick={() => move(name, 1)}>arrow_downward</PaperButton>
                                                            <PaperButton size="tiny" icon aria-label={t("games.source.maps.removeMap", { map: names().title })} disabled={working()} onClick={() => remove(name)}>close</PaperButton>
                                                        </PaperFlex>
                                                    </Show>
                                                }
                                            >
                                                {names().title}
                                            </PaperListItem>
                                        );
                                    }}
                                </For>
                            </PaperList>
                        </Show>
                        <Show when={current().workshop.length > 0}>
                            <PaperFlex direction="column" gap="half">
                                <PaperText size={2} weight={700} color="text-subtle">{t("games.source.maps.workshopMaps")}</PaperText>
                                <PaperList name="source-workshop-maps" value="" standalone>
                                    <For each={current().workshop}>
                                        {(map) => (
                                            <PaperListItem
                                                value={map.id}
                                                icon={<PictureAvatar from="steam-workshop" size="large" shape="square" url={map.previewImageUrl} alt={map.title} fallbackIcon="map" />}
                                                description={current().workshopHeld[map.id] ?? t("games.source.maps.onThisServer")}
                                                actions={<PaperButton variant="text" disabled={working() || !!current().workshopHeld[map.id]} onClick={() => setRemovingWorkshop(map)}>{t("common.remove")}</PaperButton>}
                                            >
                                                {map.title}
                                            </PaperListItem>
                                        )}
                                    </For>
                                </PaperList>
                            </PaperFlex>
                        </Show>
                        <MapPicturesCredit pictures={pictures} />
                    </PaperFlex>
                )}
            </Show>

            <PaperModal
                open={removingWorkshop() !== null}
                onClose={() => setRemovingWorkshop(null)}
                title={t("games.source.maps.removeMap", { map: shownRemoving()?.title ?? "" })}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setRemovingWorkshop(null)}>{t("common.cancel")}</PaperButton>
                        <PaperButton variant="danger" disabled={working()} onClick={() => { const map = removingWorkshop(); if (map) void removeWorkshop(map); }}>{t("common.remove")}</PaperButton>
                    </>
                }
            >
                <PaperText preset="body">
                    {t("games.source.maps.removeWorkshopBody", { map: shownRemoving()?.title ?? "" })}
                </PaperText>
            </PaperModal>

            <PaperModal
                open={adding()}
                onClose={() => setAdding(false)}
                title={t("games.source.maps.addMaps")}
                size="large"
                footer={<PaperButton variant="primary" onClick={() => setAdding(false)}>{t("games.shared.done")}</PaperButton>}
            >
                <PaperText preset="body">{t("games.source.maps.addHint")}</PaperText>
                <Show when={props.spec.workshop}>
                    <PaperFlex direction="row" gap="half">
                        <PaperChip selected={source() === "server"} onClick={() => setSource("server")}>{t("games.source.maps.onThisServer")}</PaperChip>
                        <PaperChip selected={source() === "workshop"} onClick={() => setSource("workshop")}>{t("games.source.workshop.group")}</PaperChip>
                    </PaperFlex>
                </Show>
                <Show when={joined()}>
                    <PaperQuote variant="success" icon="check_circle" onDismiss={() => setJoined("")}>{joined()}</PaperQuote>
                </Show>
                {/* one height for both sources, so switching or searching doesn't shrink the dialog and grow it again */}
                <PaperFlex direction="column" minHeight="panel-height-large">
                    <Show when={source() === "workshop" && props.spec.workshop} fallback={
                        <Show when={addable().length > 0} fallback={<PaperText color="text-subtle">{t("games.source.maps.allInRotation")}</PaperText>}>
                            <MapCards maps={choices()} pictures={pictures} disabled={working()} onPick={add} />
                        </Show>
                    }>
                        <WorkshopPane spec={props.spec} inRotation={view()?.maps ?? []} disabled={working()} onPick={(hit) => void addFromWorkshop(hit)} />
                    </Show>
                </PaperFlex>
            </PaperModal>

            <PaperModal
                open={resetting()}
                onClose={() => setResetting(false)}
                title={t("games.source.maps.resetTitle")}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setResetting(false)}>{t("common.cancel")}</PaperButton>
                        <PaperButton variant="danger" disabled={working()} onClick={() => void reset()}>{t("games.source.maps.useGameCycle")}</PaperButton>
                    </>
                }
            >
                <PaperText preset="body">
                    {t("games.source.maps.resetBody")}
                </PaperText>
            </PaperModal>
        </>
    );
}
