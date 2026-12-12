import { createSignal, Show } from "solid-js";
import { createAction, PaperAvatar, PaperButton, PaperError, PaperInput, PaperModal, PaperQuote, PaperText } from "@mileniumhq/paperui";
import ServerOverview, { EditableDetail } from "../../components/ServerOverview";
import { useServer } from "../../lib/server";
import { errorMessage } from "../../lib/failure";
import { palworld } from "./index";
import { createMetrics, createUptime, overviewStats } from "../../components/overviewStats";
import { fpsTone } from "./health";
import { t } from "../../lang";

const DESCRIPTION = "ServerDescription";

export default function PalworldOverview() {
    const { calls, gameSettings, serverStatus } = useServer();
    const description = () => String(gameSettings()[DESCRIPTION] ?? "");
    const [open, setOpen] = createSignal(false);
    const [draft, setDraft] = createSignal("");
    const saving = createAction({ message: errorMessage });
    const [pending, setPending] = createSignal(false);
    const edit = () => { setDraft(description()); setOpen(true); };
    // a failure is a toast over the dialog, which stays open to try again
    const save = () => saving.run(t("games.palworld.overview.saveFailed"), async () => {
        await calls.writeGameOptions({ patch: { [DESCRIPTION]: draft().trim() } });
        setPending(serverStatus() !== "offline");
        setOpen(false);
    });

    const metrics = createMetrics(calls.palworldMetrics);
    const uptime = createUptime();

    return (
        <ServerOverview
            // strings: brand name
            avatar={<PaperAvatar size="xlarge" shape="square" src={palworld.art.icon} alt="Palworld" fallbackIcon="pets" />}
            detail={
                <EditableDetail edit={t("games.palworld.overview.editDescription")} onEdit={edit}>
                    <Show when={description()} fallback={<PaperText color="text-subtle">{t("games.palworld.overview.noDescription")}</PaperText>}>
                        <PaperText color="text-subtle">{description()}</PaperText>
                    </Show>
                </EditableDetail>
            }
            software="Steam" // strings: brand name
            control={palworld.describe({ software: "", version: "" }).control}
            stats={metrics.value() && overviewStats(
                uptime(),
                { icon: "speed", label: t("games.palworld.overview.serverFps"), value: String(Math.round(metrics.value()!.serverfpsaverage)), tone: fpsTone(metrics.value()!.serverfpsaverage) },
                { icon: "wb_sunny", label: t("games.palworld.overview.inGameDays"), value: String(metrics.value()!.days) },
            )}
        >
            <Show when={metrics.error()}>
                {(err) => (
                    <PaperError
                        title={t("games.palworld.overview.healthFailed")}
                        error={err()}
                        action={{ label: t("games.shared.tryAgain"), disabled: metrics.loading(), onClick: () => void metrics.reload() }}
                    />
                )}
            </Show>
            <Show when={pending()}>
                <PaperQuote variant="warning" icon="info" title={t("games.palworld.overview.savedTitle")} onDismiss={() => setPending(false)}>
                    {t("games.palworld.overview.savedBody")}
                </PaperQuote>
            </Show>

            <PaperModal
                open={open()}
                onClose={() => setOpen(false)}
                title={t("games.palworld.overview.dialogTitle")}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setOpen(false)}>{t("common.cancel")}</PaperButton>
                        <PaperButton variant="primary" disabled={saving.busy() || draft().trim() === description()} onClick={() => void save()}>
                            {saving.busy() ? t("games.palworld.overview.saving") : t("common.save")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">{t("games.palworld.overview.dialogBody")}</PaperText>
                <PaperInput
                    label={t("games.palworld.overview.field")}
                    fullWidth
                    value={draft()}
                    maxLength={256}
                    onInput={(e) => setDraft(e.currentTarget.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && !saving.busy() && draft().trim() !== description()) void save(); }}
                />
            </PaperModal>
        </ServerOverview>
    );
}
