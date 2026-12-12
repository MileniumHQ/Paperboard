import { Show } from "solid-js";
import { PaperAvatar, PaperCopyButton, PaperError, PaperFlex, PaperQuote, PaperText } from "@mileniumhq/paperui";
import ServerOverview from "../../components/ServerOverview";
import { useServer } from "../../lib/server";
import { valheim } from "./index";
import { createMetrics, createUptime, overviewStats } from "../../components/overviewStats";
import { t } from "../../lang";

export default function ValheimOverview() {
    const { calls, gameSettings } = useServer();
    // what the running server was started with, and with crossplay the relay's join code
    const session = createMetrics(calls.valheimSession);
    const uptime = createUptime();
    // options are for the next start; while it runs, these are the run's own
    const world = () => session.value()?.world ?? String(gameSettings().world ?? "");
    const listed = () => session.value()?.listed ?? gameSettings().public === true;
    // the name players see in the server list
    const name = () => String(gameSettings().name ?? "");
    const joinCode = () => session.value()?.joinCode ?? null;

    return (
        <ServerOverview
            // strings: brand name
            avatar={<PaperAvatar size="xlarge" shape="square" src={valheim.art.icon} alt="Valheim" fallbackIcon="forest" />}
            detail={
                <PaperFlex direction="row" gap="half" align="center" wrap>
                    <PaperText color="text-subtle">{name()}</PaperText>
                    <Show when={joinCode()}>
                        {(code) => (
                            <PaperFlex direction="row" gap="onefourth" align="center">
                                <PaperText color="text-subtle">{t("games.valheim.overview.joinCode", { code: code() })}</PaperText>
                                <PaperCopyButton text={code()} title={t("games.valheim.overview.copyJoinCode")} />
                            </PaperFlex>
                        )}
                    </Show>
                </PaperFlex>
            }
            software="Steam" // strings: brand name
            control={valheim.describe({ software: "", version: "" }).control}
            // Valheim saves on its own and as it stops; it can't be asked to save
            world={false}
            stats={overviewStats(
                uptime(),
                { icon: "public", label: t("games.valheim.overview.world"), value: world() },
                { icon: "list", label: t("games.valheim.overview.serverList"), value: listed() ? t("games.valheim.overview.listed") : t("games.valheim.overview.notListed") },
            )}
        >
            <Show when={session.error()}>
                {(err) => (
                    <PaperError
                        title={t("games.valheim.overview.sessionFailed")}
                        error={err()}
                        action={{ label: t("games.shared.tryAgain"), disabled: session.loading(), onClick: () => void session.reload() }}
                    />
                )}
            </Show>
            <Show when={session.value()?.crossplay}>
                <PaperQuote variant="monochrome" icon="hub" title={t("games.valheim.overview.crossplayTitle")}>
                    <Show when={joinCode()} fallback={t("games.valheim.overview.registering")}>
                        {session.value()?.address ? t("games.valheim.overview.crossplayBodyAddress", { address: session.value()!.address! }) : t("games.valheim.overview.crossplayBody")}
                    </Show>
                </PaperQuote>
            </Show>
        </ServerOverview>
    );
}
