import { createEffect, createSignal, on, Show } from "solid-js";
import { PaperButton, PaperCard, PaperError, PaperFlex, PaperIcon, PaperLoader, PaperModal, PaperPageHeader, PaperQuote, PaperSettingItem, PaperSettingList, PaperTable, PaperText, PaperToggle, createAction, createRead } from "@mileniumhq/paperui";
import { useServer } from "../../lib/server";
import { errorMessage } from "../../lib/failure";
import type { RustMapView } from "./index";
import styles from "./Map.module.css";
import { t } from "../../lang";

/**
 * The map a Rust server plays, and its wipe: a fresh map with everything on
 * it gone, as Rust servers do every month or so, with or without what players
 * have learned to craft. The old map moves to a trash folder in the server
 * folder; nothing is deleted.
 */
export default function RustMap(props: { active: boolean }) {
    const { calls, serverStatus, onChanged } = useServer();
    const [open, setOpen] = createSignal(false);
    const [blueprints, setBlueprints] = createSignal(false);
    const wiping = createAction({ message: errorMessage });
    /** set once a wipe is done: whether it moved a map to the trash, as the wipe says */
    const [wiped, setWiped] = createSignal<{ trashed: boolean }>();

    // the map, and the map from above: undefined until read, null until the server draws it
    const map = createRead(
        async (): Promise<{ view: RustMapView; picture: string | null }> => ({ view: await calls.rustMap(), picture: await calls.rustMapPicture() }),
        { source: () => props.active && serverStatus(), changed: onChanged, message: errorMessage },
    );
    const view = () => map.value()?.view;
    const picture = () => map.value()?.picture;
    const [drawing, setDrawing] = createSignal(false);
    // a refused draw is not tried again by itself: Try again draws it
    const [pictureError, setPictureError] = createSignal("");
    // a running server without a picture of its map draws one, once each read lands
    createEffect(
        on(map.loading, (loading) => {
            if (!loading && !map.error() && picture() === null && serverStatus() === "online" && !drawing() && !pictureError()) void draw();
        }, { defer: true }),
    );

    const draw = async () => {
        setDrawing(true);
        setPictureError("");
        try {
            const drawn = await calls.rustMapDraw();
            map.set((prev) => prev && { ...prev, picture: drawn });
        } catch (err) {
            setPictureError(errorMessage(err));
        } finally {
            setDrawing(false);
        }
    };

    const ask = () => { setBlueprints(false); setOpen(true); };
    // a failure is a toast over the dialog, which stays open
    const wipe = () => wiping.run(t("games.rust.map.wipeFailed"), async () => {
        const { trashed, ...next } = await calls.rustWipe({ blueprints: blueprints() });
        map.set({ view: next, picture: null });
        setWiped({ trashed });
        setOpen(false);
    });

    return (
        <>
            <PaperPageHeader icon="map" title={t("games.shared.tabs.map")} />

            <Show when={serverStatus() !== "offline"}>
                <PaperQuote variant="warning" icon="warning" title={t("games.rust.map.runningTitle")}>{t("games.rust.map.stopToWipe")}</PaperQuote>
            </Show>
            <Show when={wiped()}>
                <PaperQuote variant="success" icon="check_circle" title={t("games.rust.map.wipedTitle")} onDismiss={() => setWiped(undefined)}>
                    {wiped()!.trashed ? t("games.rust.map.wipedBodyTrashed") : t("games.rust.map.wipedBody")}
                </PaperQuote>
            </Show>

            {/* above the map as it was read before, or in its place */}
            <Show when={map.error()}>
                {(err) => (
                    <PaperError
                        fill={!view()}
                        title={t("games.rust.map.loadFailed")}
                        error={err()}
                        action={{ label: t("games.shared.tryAgain"), disabled: map.loading(), onClick: () => void map.reload() }}
                    />
                )}
            </Show>
            <Show when={view() || !map.error()}>
            <PaperCard>
                <PaperFlex direction="row" wrap gap="full" padding="full" align="flex-start">
                <PaperFlex grow maxWidth="panel-small" minWidth="field-wide" fullWidth>
                    <Show
                        when={picture()}
                        fallback={
                            <PaperFlex center direction="column" gap="half" fullWidth class={styles.picture}>
                                <Show
                                    when={!pictureError()}
                                    fallback={
                                        <PaperError
                                            fill
                                            title={t("games.rust.map.drawFailed")}
                                            error={pictureError()}
                                            action={{ label: t("games.shared.tryAgain"), disabled: serverStatus() !== "online" || drawing(), onClick: () => void draw() }}
                                        />
                                    }
                                >
                                    <Show
                                        when={drawing()}
                                        fallback={<PaperText preset="body" color="text-subtle">{picture() === null ? t("games.rust.map.drawsWhenRunning") : ""}</PaperText>}
                                    >
                                        <PaperLoader loaderStatus="indeterminate" label={t("games.rust.map.drawing")} />
                                    </Show>
                                </Show>
                            </PaperFlex>
                        }
                    >
                        {(src) => <img class={styles.picture} src={src()} alt={t("games.rust.map.pictureAlt", { size: String(view()?.size ?? ""), seed: String(view()?.seed ?? "") })} />}
                    </Show>
                </PaperFlex>
                <PaperFlex direction="column" gap="half" flex="1 1 0" minWidth="field-wide">
                    <PaperText size={3} weight={700}>{t("games.rust.map.procedural")}</PaperText>
                    <PaperText preset="body" color="text-subtle">
                        {t("games.rust.map.proceduralBody")}
                    </PaperText>
                    <PaperTable>
                        <tbody>
                            <tr>
                                <th>{t("games.rust.map.size")}</th>
                                <td>{view() ? t("games.rust.map.sizeMetres", { size: String(view()!.size) }) : t("games.rust.map.notRead")}</td>
                            </tr>
                            <tr>
                                <th>{t("games.rust.map.seed")}</th>
                                <td>{view()?.seed ?? t("games.rust.map.notRead")}</td>
                            </tr>
                            <tr>
                                <th>{t("games.rust.map.status")}</th>
                                <td>{view() ? (view()!.made ? t("games.rust.map.made") : t("games.rust.map.madeNextStart")) : t("games.rust.map.notRead")}</td>
                            </tr>
                        </tbody>
                    </PaperTable>
                </PaperFlex>
                </PaperFlex>
            </PaperCard>
            </Show>

            <PaperFlex direction="row" justify="flex-end" gap="full" fullWidth>
                <PaperButton variant="danger" disabled={serverStatus() !== "offline" || !view()} onClick={ask}>
                    <PaperIcon>restart_alt</PaperIcon>
                    {t("games.rust.map.wipe")}
                </PaperButton>
            </PaperFlex>

            <PaperModal
                open={open()}
                onClose={() => setOpen(false)}
                title={t("games.rust.map.wipeTitle")}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setOpen(false)}>{t("common.cancel")}</PaperButton>
                        <PaperButton variant="danger" disabled={wiping.busy()} onClick={() => void wipe()}>
                            {wiping.busy() ? t("games.rust.map.wiping") : t("games.rust.map.wipe")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">
                    {t("games.rust.map.wipeBody")}
                </PaperText>
                <PaperSettingList autoHeight>
                    <PaperSettingItem title={t("games.rust.map.blueprintsTitle")} description={t("games.rust.map.blueprintsDescription")}>
                        <PaperToggle checked={blueprints()} disabled={wiping.busy()} aria-label={t("games.rust.map.blueprintsTitle")} onChange={setBlueprints} />
                    </PaperSettingItem>
                </PaperSettingList>
            </PaperModal>
        </>
    );
}
