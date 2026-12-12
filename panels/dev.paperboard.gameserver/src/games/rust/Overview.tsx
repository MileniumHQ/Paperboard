import { Show } from "solid-js";
import { PaperAvatar, PaperError, PaperText } from "@mileniumhq/paperui";
import ServerOverview from "../../components/ServerOverview";
import { useServer } from "../../lib/server";
import { createMetrics, createUptime, overviewStats } from "../../components/overviewStats";
import { rust } from "./index";
import { fpsTone } from "./health";
import { t } from "../../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

export default function RustOverview() {
    const { calls, gameSettings } = useServer();
    const description = () => String(gameSettings().description ?? "");
    const metrics = createMetrics(calls.rustMetrics);
    const uptime = createUptime();

    return (
        <ServerOverview
            // strings: brand name
            avatar={<PaperAvatar size="xlarge" shape="square" src={rust.art.icon} alt="Rust" fallbackIcon="forest" />}
            detail={
                <Show when={description()} fallback={<PaperText color="text-subtle">{t("games.rust.overview.noDescription")}</PaperText>}>
                    <PaperText color="text-subtle">{description()}</PaperText>
                </Show>
            }
            software="Steam" // strings: brand name
            control={rust.describe({ software: "", version: "" }).control}
            stats={metrics.value() && overviewStats(
                uptime(),
                { icon: "speed", label: t("games.rust.overview.serverFps"), value: String(Math.round(metrics.value()!.Framerate)), tone: fpsTone(metrics.value()!.Framerate) },
                { icon: "deployed_code", label: t("games.rust.overview.entities"), value: metrics.value()!.EntityCount.toLocaleString(currentLanguage()) },
            )}
        >
            <Show when={metrics.error()}>
                {(err) => (
                    <PaperError
                        title={t("games.rust.overview.healthFailed")}
                        error={err()}
                        action={{ label: t("games.shared.tryAgain"), disabled: metrics.loading(), onClick: () => void metrics.reload() }}
                    />
                )}
            </Show>
        </ServerOverview>
    );
}
