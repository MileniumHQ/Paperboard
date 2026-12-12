import { Show } from "solid-js";
import { createRead, PaperAvatar, PaperError, PaperText } from "@mileniumhq/paperui";
import ServerOverview from "../../components/ServerOverview";
import { useServer } from "../../lib/server";
import { errorMessage } from "../../lib/failure";
import { factorio } from "./index";
import { createUptime, overviewStats } from "../../components/overviewStats";
import { t } from "../../lang";

export default function FactorioOverview() {
    const { calls, gameSettings, serverStatus, onChanged } = useServer();
    // the world and its mods change as the server starts and stops
    const status = createRead(() => calls.factorioStatus(), { source: serverStatus, changed: onChanged, message: errorMessage });
    const uptime = createUptime();
    const name = () => String(gameSettings().name ?? "");
    const world = () => status.value()?.world ?? null;
    const failure = () => status.error() ?? "";

    return (
        <ServerOverview
            // strings: brand name
            avatar={<PaperAvatar size="xlarge" shape="square" src={factorio.art.icon} alt="Factorio" fallbackIcon="factory" />}
            detail={<PaperText color="text-subtle">{name()}</PaperText>}
            // which game the world is played as: the expansion, or the base game alone
            software={status.value() ? (status.value()!.spaceAge ? t("games.factorio.overview.spaceAge") : t("games.factorio.overview.baseGame")) : "Factorio"}
            control={factorio.describe({ software: "", version: "" }).control}
            stats={overviewStats(
                uptime(),
                { icon: "public", label: t("games.factorio.overview.world"), value: world() ?? "…" },
                { icon: gameSettings().password ? "lock" : "lock_open", label: t("games.factorio.overview.joinPassword"), value: gameSettings().password ? t("games.factorio.overview.passwordOn") : t("games.factorio.overview.passwordOff") },
            )}
        >
            <Show when={failure()}>
                {(err) => (
                    <PaperError
                        title={t("games.factorio.overview.statusFailed")}
                        error={err()}
                        action={{ label: t("games.shared.tryAgain"), disabled: status.loading(), onClick: () => void status.reload() }}
                    />
                )}
            </Show>
        </ServerOverview>
    );
}
