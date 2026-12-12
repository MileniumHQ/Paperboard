import { createSignal, Show } from "solid-js";
import { PaperAvatar, PaperQuote, PaperText } from "@mileniumhq/paperui";
import ServerOverview, { EditableDetail } from "../../components/ServerOverview";
import { MotdEditor, MotdPreview } from "../../components/Motd";
import { useServer } from "../../lib/server";
import { createUptime, overviewStats } from "../../components/overviewStats";
import { terraria } from "./index";
import { terrariaMotd } from "./motd";
import { softwareName, terrariaSoftware } from "./catalog";
import { t } from "../../lang";

export default function TerrariaOverview() {
    const { calls, gameSettings, serverMotd, serverSoftware } = useServer();
    const [motdOpen, setMotdOpen] = createSignal(false);
    const [motdPending, setMotdPending] = createSignal(false);
    const uptime = createUptime();
    const saveMotd = async (motd: string) => {
        const result = await calls.terrariaMotd({ motd });
        setMotdPending(result.appliesOnRestart);
    };

    return (
        <ServerOverview
            // strings: brand name
            avatar={<PaperAvatar size="xlarge" shape="square" src={terraria.art.icon} alt="Terraria" fallbackIcon="landscape" />}
            detail={
                <EditableDetail edit={t("games.terraria.overview.editMotd")} onEdit={() => setMotdOpen(true)}>
                    <Show when={serverMotd()} fallback={<PaperText color="text-subtle">{t("games.terraria.overview.noMotd")}</PaperText>}>
                        <MotdPreview motd={serverMotd()} dialect={terrariaMotd} />
                    </Show>
                </EditableDetail>
            }
            software={softwareName(terrariaSoftware(serverSoftware()))}
            stats={overviewStats(
                uptime(),
                { icon: "public", label: t("games.terraria.overview.activeWorld"), value: String(gameSettings().world ?? "World") },
                { icon: gameSettings().password ? "lock" : "lock_open", label: t("games.terraria.overview.joinPassword"), value: gameSettings().password ? t("games.terraria.overview.passwordOn") : t("games.terraria.overview.passwordOff") },
            )}
        >
            <Show when={motdPending()}>
                <PaperQuote variant="warning" icon="info" title={t("games.terraria.overview.motdCleared")} onDismiss={() => setMotdPending(false)}>
                    {t("games.terraria.overview.motdClearedBody")}
                </PaperQuote>
            </Show>

            <MotdEditor
                open={motdOpen()}
                onClose={() => setMotdOpen(false)}
                dialect={terrariaMotd}
                title={t("games.terraria.overview.motdTitle")}
                source={t("games.terraria.overview.motdSource")}
                load={async () => String((await calls.readGameOptions()).motd ?? "")}
                save={saveMotd}
            />
        </ServerOverview>
    );
}
