import { createMemo, createSignal, Show } from "solid-js";
import { createAction, createRead, PaperAvatar, PaperButton, PaperError, PaperModal, PaperText } from "@mileniumhq/paperui";
import { LoadingBar } from "../../components/LoadingBar";
import ServerOverview, { EditableDetail } from "../../components/ServerOverview";
import { useServer } from "../../lib/server";
import { errorMessage } from "../../lib/failure";
import type { GameDefinition } from "../types";
import { createMetrics, createUptime, overviewStats } from "../../components/overviewStats";
import { humanizeIdentifier } from "../../core/format";
import { mapMode, type SourceGameSpec } from "./index";
import MapCards, { mapChoices, mapNames } from "./MapCards";
import { createMapPictures } from "./useMapPictures";
import { createWorkshopMaps } from "./useWorkshopMaps";
import { canonicalMap } from "./workshop";
import { t } from "../../lang";

export default function SourceOverview(props: { spec: SourceGameSpec; game: GameDefinition }) {
    const { calls, gameSettings, serverLevel, serverStatus, onChanged } = useServer();
    const features = props.game.describe({ software: "", version: "" });
    // a running server's own map, which its map cycle changes; the one it starts on otherwise
    const map = () => canonicalMap(serverLevel() ?? String(gameSettings().map ?? ""));
    const [open, setOpen] = createSignal(false);
    // the installed maps, read each time the dialog opens
    const listed = createRead((): Promise<string[]> => calls.sourceMaps(), { source: open, changed: onChanged, message: errorMessage });
    const maps = () => listed.value() ?? [];
    const [choice, setChoice] = createSignal("");
    const changing = createAction({ message: errorMessage });
    const busy = changing.busy;
    const pictures = createMapPictures(props.spec);
    const uptime = createUptime();
    const metrics = createMetrics(calls.sourceMetrics);
    /** how the server plays: the game mode it was started in, or its map's; a map of no listed mode is a custom one */
    const mode = () => {
        const chosen = gameSettings().gamemode;
        if (typeof chosen !== "string") return label(map()) ?? t("games.source.overview.custom");
        const option = props.spec.options.find((o) => o.id === "gamemode");
        return (option?.kind === "select" ? option.choices.find((c) => c.value === chosen)?.label : undefined) ?? humanizeIdentifier(chosen);
    };
    const workshop = createWorkshopMaps(props.spec);
    const choices = createMemo(() => [...mapChoices(props.spec, maps()), ...workshop.choices()]);

    const edit = () => {
        setChoice(map());
        setOpen(true);
        if (props.spec.workshop) void workshop.reload();
    };
    const change = () =>
        // a failure is a toast over the dialog, which stays open
        changing.run(t("games.source.overview.changeFailed"), async () => {
            await calls.sourceChangeMap({ map: choice() });
            setOpen(false);
        });
    const label = (name: string) => mapMode(props.spec, name);
    /** the map as people name it: its Workshop title or real name, the file name beside it, and what it plays as */
    const detail = () => {
        const workshopTitle = workshop.titleOf(map());
        const names = mapNames({ name: map(), title: workshopTitle, mode: label(map()) }, pictures);
        return [names.title, names.file, workshopTitle ? t("games.source.workshop.group") : label(map())].filter(Boolean).join(" · ");
    };

    return (
        <ServerOverview
            avatar={<PaperAvatar size="xlarge" shape="square" src={props.game.art.icon} alt={props.spec.name} fallbackIcon={props.spec.icon} />}
            detail={
                <EditableDetail edit={t("games.source.overview.changeMap")} onEdit={() => void edit()}>
                    <PaperText color="text-subtle">{detail()}</PaperText>
                </EditableDetail>
            }
            software="Steam" // strings: brand name
            control={features.control}
            world={features.calls.includes("saveWorld")}
            stats={metrics.value() && overviewStats(
                uptime(),
                { icon: "smart_toy", label: t("games.source.overview.bots"), value: String(metrics.value()!.bots) },
                { icon: "sports_esports", label: t("games.source.overview.gameMode"), value: mode() },
            )}
        >
            <Show when={metrics.error()}>
                {(err) => (
                    <PaperError
                        title={t("games.source.overview.figuresFailed")}
                        error={err()}
                        action={{ label: t("games.shared.tryAgain"), disabled: metrics.loading(), onClick: () => void metrics.reload() }}
                    />
                )}
            </Show>

            <PaperModal
                open={open()}
                onClose={() => setOpen(false)}
                title={t("games.source.overview.changeMap")}
                size="large"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setOpen(false)}>{t("common.cancel")}</PaperButton>
                        <PaperButton variant="primary" disabled={busy() || !choice() || choice() === map()} onClick={() => void change()}>
                            {busy() ? t("games.source.overview.changing") : t("games.source.overview.changeMap")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">
                    {serverStatus() === "online"
                        ? t("games.source.overview.changeNowOnline")
                        : t("games.source.overview.changeNextStart")}
                </PaperText>
                <Show when={workshop.error()}>
                    {(err) => <PaperError title={t("games.source.overview.workshopFailed")} error={err()} action={{ label: t("games.shared.tryAgain"), onClick: () => void workshop.reload() }} />}
                </Show>
                <Show
                    when={maps().length > 0}
                    fallback={
                        <Show when={listed.error()} fallback={<LoadingBar label={t("games.source.overview.loadingMaps")} />}>
                            {(err) => (
                                <PaperError
                                    fill
                                    title={t("games.source.overview.mapsFailed")}
                                    error={err()}
                                    action={{ label: t("games.shared.tryAgain"), disabled: listed.loading(), onClick: () => void listed.reload() }}
                                />
                            )}
                        </Show>
                    }
                >
                    <MapCards maps={choices()} value={choice()} pictures={pictures} disabled={busy()} onPick={setChoice} />
                </Show>
            </PaperModal>
        </ServerOverview>
    );
}
