import { createMemo, createSignal, For, Show } from "solid-js";
import {
    PaperButton,
    PaperEmptyState,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperLink,
    PaperLoader,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperQuote,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperStagger,
    PaperText,
    sameData,
} from "@mileniumhq/paperui";
import { mapMode, type SourceGameSpec } from "./index";
import type { MapPicturesState } from "./useMapPictures";
import { workshopId } from "./workshop";
import { createServedPicture } from "../../lib/pictures";
import { t } from "../../lang";

/** A map to choose, as a card. */
export interface MapChoice {
    /** what the server calls it: the file name, or workshop/<id> */
    name: string;
    /** the card's title, when the name is no way to know it by */
    title?: string;
    /** its Steam Workshop preview's address, which the service fetches; other maps' pictures are the game's */
    preview?: string;
    /** what it plays as ("Capture the Flag"); the filter chips group by it */
    mode?: string;
    /** a line at the card's foot, as a mod card's stat: "42.7k subscribers", "In the rotation" */
    note?: string;
}

/** Installed maps as cards, named by the mode their prefix gives. */
export const mapChoices = (spec: SourceGameSpec, names: readonly string[]): MapChoice[] => names.map((name) => ({ name, mode: mapMode(spec, name) }));

/** Why there are no pictures, where they would be: above what they would illustrate, never below a long grid. */
export function MapPicturesFailure(props: { pictures: MapPicturesState }) {
    return (
        <Show when={props.pictures.error()}>
            <PaperQuote variant="warning" icon="image" title={t("games.source.mapCards.picturesUnavailable")}>
                <PaperFlex direction="column" gap="half" align="flex-start">
                    <span>{props.pictures.error()}</span>
                    <span>{t("games.source.mapCards.worksWithout")}</span>
                    <PaperButton onClick={() => props.pictures.retry()}>{t("games.shared.tryAgain")}</PaperButton>
                </PaperFlex>
            </PaperQuote>
        </Show>
    );
}

/** Where the pictures come from. */
export function MapPicturesCredit(props: { pictures: MapPicturesState }) {
    return (
        <Show when={props.pictures.source()}>
            {(source) => (
                <PaperText size={1} color="text-subtle">
                    {t.parts("games.source.mapCards.creditsFrom", { source: <PaperLink href={source().url} target="_blank">{source().name}</PaperLink> })}
                </PaperText>
            )}
        </Show>
    );
}

/** A map whose picture is still coming from the server. */
function PictureLoading() {
    return (
        <PaperFlex center fullWidth fullHeight>
            <PaperLoader loaderStatus="indeterminate" delay={400} label={t("games.source.mapCards.loadingPicture")} />
        </PaperFlex>
    );
}

/** A map without a picture says so, and that its picture failed, naming why to whoever points at it; it is not given another map's. */
function NoPicture(props: { failed?: string | null }) {
    const why = () => (props.failed ? t("games.source.mapCards.pictureFailed", { error: props.failed }) : undefined);
    return (
        <PaperFlex center fullWidth fullHeight direction="column" gap="onefourth" title={why()} role={why() ? "img" : undefined} aria-label={why()}>
            <PaperText size={10} color={props.failed ? "danger-ink" : "text-subtle"}><PaperIcon>{props.failed ? "broken_image" : "map"}</PaperIcon></PaperText>
            <PaperText size={1} color="text-subtle">{props.failed ? t("games.source.mapCards.didntLoad") : t("games.source.mapCards.noPicture")}</PaperText>
        </PaperFlex>
    );
}

/**
 * What a map is called to people: its Workshop title, or the real name the
 * game's wiki gives it ("2Fort"). `file` is the name the server knows it by
 * when that says something more; a Workshop map's id does not. A map nothing
 * names, such as one made at home, is called by its file name alone. The wiki
 * tells two maps of one name apart with their mode ("Well (Control Point)");
 * everywhere a map is shown its mode is shown beside it, so that is left off.
 */
export function mapNames(map: MapChoice, pictures: Pick<MapPicturesState, "titleOf">): { title: string; file?: string } {
    const named = map.title ?? pictures.titleOf(map.name);
    const title = named && map.mode && named.endsWith(` (${map.mode})`) ? named.slice(0, -` (${map.mode})`.length) : named;
    return title ? { title, file: workshopId(map.name) ? undefined : map.name } : { title: map.name };
}

/**
 * A card's name on one line, cut with an ellipsis: a wrapped name would make
 * its whole row of cards taller. The full name is its tooltip.
 */
const oneLine = (name: string, size: 1 | 4) =>
    size === 4 ? (
        <PaperText as="div" size={4} weight={700} truncate title={name}>{name}</PaperText>
    ) : (
        <PaperText as="div" size={1} color="text-subtle" truncate title={name}>{name}</PaperText>
    );

const otherMode = () => t("games.source.mapCards.otherMode");
const ALL_MODES = "";

/**
 * Maps to choose from as picture cards, searchable and filtered by mode.
 * `value` is the chosen one; picking is the parent's to act on.
 */
export default function MapCards(props: {
    maps: readonly MapChoice[];
    value?: string;
    disabled?: boolean;
    /** wording for the search box */
    placeholder?: string;
    pictures: MapPicturesState;
    /** leave out each card's mode, when every card has the same one */
    hideMode?: boolean;
    /** only the cards: no search, mode filter or credit line, for a list that is already what was asked for */
    bare?: boolean;
    onPick(name: string): void;
}) {
    const [query, setQuery] = createSignal("");
    const [mode, setMode] = createSignal<string | null>(null);
    const modeOf = (map: MapChoice) => map.mode ?? otherMode();
    // a map is the card of its name: a caller's list made again, with the
    // same maps in it, keeps every card and its picture where they are
    const maps = createMemo<readonly MapChoice[]>((prev) => {
        const byName = new Map(prev.map((map) => [map.name, map]));
        return props.maps.map((map) => {
            const old = byName.get(map.name);
            return old && sameData(old, map) ? old : map;
        });
    }, []);
    const modes = createMemo(() => {
        const counts = new Map<string, number>();
        for (const map of maps()) counts.set(modeOf(map), (counts.get(modeOf(map)) ?? 0) + 1);
        return [...counts].sort(([a], [b]) => (a === otherMode() ? 1 : b === otherMode() ? -1 : a.localeCompare(b)));
    });
    // a mode picked while the menu showed counts only while it still shows
    const pickedMode = () => (modes().length > 1 ? mode() : null);
    const shown = createMemo(() => {
        const words = query().toLowerCase().split(/\s+/).filter(Boolean);
        return maps().filter((map) => {
            if (pickedMode() !== null && modeOf(map) !== pickedMode()) return false;
            const text = `${map.name} ${mapNames(map, props.pictures).title} ${map.mode ?? ""}`.toLowerCase();
            return words.every((word) => text.includes(word));
        });
    });

    return (
        <PaperFlex direction="column" gap="half">
            <Show when={!props.bare}>
            <MapPicturesFailure pictures={props.pictures} />
            <PaperFlex direction="row" gap="half" align="center">
                <PaperInput fullWidth icon="search" placeholder={props.placeholder ?? t("games.source.mapCards.mapPlaceholder")} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
                <Show when={modes().length > 1}>
                    <PaperSelectMenu name="map-mode" placeholder={t("games.source.mapCards.allModes")} value={mode() ?? ALL_MODES} onValueChange={(value) => setMode(value === ALL_MODES ? null : String(value))}>
                        <PaperSelectMenuItem value={ALL_MODES} description={t("games.source.mapCards.mapCount", { count: maps().length })}>{t("games.source.mapCards.allModes")}</PaperSelectMenuItem>
                        <For each={modes()}>
                            {([name, count]) => <PaperSelectMenuItem value={name} description={t("games.source.mapCards.mapCount", { count })}>{name}</PaperSelectMenuItem>}
                        </For>
                    </PaperSelectMenu>
                </Show>
            </PaperFlex>
            </Show>
            <Show
                when={shown().length > 0}
                fallback={<PaperEmptyState icon="search" title={t("games.source.mapCards.noMatchTitle")}>{t("games.source.mapCards.noMatchBody")}</PaperEmptyState>}
            >
                <PaperStagger as={PaperMediaCardGroup} minCardWidth="field" delay={80}>
                    <For each={shown()}>
                        {(map) => {
                            const names = () => mapNames(map, props.pictures);
                            const preview = createServedPicture(() => "steam-workshop", () => map.preview);
                            return (
                                <PaperMediaCard
                                    banner={
                                        preview.src() ?? props.pictures.of(map.name) ??
                                        (preview.loading() || props.pictures.loading(map.name) ? <PictureLoading /> : <NoPicture failed={preview.error()} />)
                                    }
                                    bannerAlt={names().title}
                                    title={oneLine(names().title, 4)}
                                    subtitle={names().file ? oneLine(names().file!, 1) : undefined}
                                    description={props.hideMode ? undefined : map.mode}
                                    footerLeft={map.note ? <PaperText size={2} color="text-subtle">{map.note}</PaperText> : undefined}
                                    selected={props.value === map.name}
                                    disabled={props.disabled}
                                    onClick={() => props.onPick(map.name)}
                                />
                            );
                        }}
                    </For>
                </PaperStagger>
            </Show>
            <Show when={!props.bare}>
                <MapPicturesCredit pictures={props.pictures} />
            </Show>
        </PaperFlex>
    );
}
