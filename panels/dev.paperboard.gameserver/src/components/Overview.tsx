import { minecraftSoftware } from "../games/minecraft/index";
import { createMemo, createSignal, Show } from "solid-js";
import {
    PaperFlex,
    PaperButton,
    PaperError,
    PaperQuote,
    PaperAvatar,
    PaperContextMenu,
    PaperContextMenuItem,
    useContextMenuState,
    createRead,
    showError,
} from "@mileniumhq/paperui";
import { useServer } from "../lib/server";
import { createUptime, overviewStats } from "./overviewStats";
import { SOFTWARE_NAMES } from "../lib/software";
import ServerOverview from "./ServerOverview";
import { MotdEditor, MotdPreview } from "./Motd";
import { PANEL_ID } from "../service/contract";
import { parseProperties } from "../core/properties";
import { readServerPropertiesStrict, whitelistDefault } from "../lib/properties";
import { DEFAULT_MOTD, minecraftMotd } from "../core/motd";
import { countJsonEntries, joinRestriction, type JoinRestriction } from "../core/whitelist";
import { setServerIconFromFile } from "../lib/serverIcon";
import { errorMessage } from "../lib/failure";
import { t } from "../lang";

export default function Overview(props: {
    /** true while this tab is shown: the whitelist check re-runs then */
    active: boolean;
    /** opens another tab of the panel */
    onOpenTab: (tab: "players" | "options") => void;
    /** whether this version has a Players tab */
    hasPlayersTab: boolean;
}) {
    const { calls, files, ramAllocation, serverStatus, serverMotd, serverSoftware, serverVersion, loadServerConfig, onChanged } = useServer();
    const [motdOpen, setMotdOpen] = createSignal(false);
    const uptime = createUptime();

    // the whitelist can lock everyone but operators out, and 26.3 turns it
    // on for new servers; say so where people look when friends can't join.
    // Checked again whenever the tab is shown, and the server starts, stops or changes version
    const whitelist = createRead(
        async () => {
            const [properties, list, ops] = await Promise.all([
                files.read("server.properties", PANEL_ID),
                files.read("whitelist.json", PANEL_ID),
                files.read("ops.json", PANEL_ID),
            ]);
            const parsed = properties ? parseProperties(properties) : {};
            const on = parsed["white-list"] ?? whitelistDefault(serverVersion());
            return { world: parsed["level-name"] || "world", restriction: joinRestriction(on === "true", countJsonEntries(list), countJsonEntries(ops)) };
        },
        { source: () => props.active && [serverStatus(), serverVersion()], changed: onChanged, message: errorMessage },
    );
    // unreadable files make no claim either way, and say so
    const restriction = (): JoinRestriction => (whitelist.error() === null ? (whitelist.value()?.restriction ?? null) : null);
    // the world the server runs: server.properties' level-name, "world" when it names none
    const world = createMemo((prev: string) => whitelist.value()?.world ?? prev, "world");

    // the server list icon: the avatar's edit button opens the file picker,
    // and a right click offers to change or remove it
    const iconRead = createRead(() => calls.readServerIcon(), { changed: onChanged, message: errorMessage });
    const icon = () => iconRead.value() ?? null;
    let iconPicker!: HTMLInputElement;

    const changeIcon = async (file: File | undefined) => {
        if (!file) return;
        try {
            iconRead.set(await setServerIconFromFile(calls, file));
        } catch (err) {
            showError(t("overview.iconChangeFailedTitle"), errorMessage(err));
        }
    };

    const iconMenu = useContextMenuState("mouse");
    const removeIcon = async () => {
        iconMenu.close();
        try {
            await calls.removeServerIcon();
            iconRead.set(null);
        } catch (err) {
            showError(t("overview.iconRemoveFailedTitle"), errorMessage(err));
        }
    };

    return (
        <ServerOverview
            stats={overviewStats(
                uptime(),
                { icon: "public", label: t("overview.world"), value: world() },
                { icon: "memory", label: t("overview.memoryLimit"), value: t("overview.memoryValue", { gb: ramAllocation() }) },
            )}
            avatar={
                <>
                    <PaperAvatar
                        size="xlarge"
                        shape="square"
                        src={icon() ?? undefined}
                        alt={t("overview.serverIcon")}
                        fallbackIcon="image"
                        editLabel={t("overview.changeIcon")}
                        onEdit={() => iconPicker.click()}
                        onContextMenu={iconMenu.openAtCursor}
                    />
                    <PaperContextMenu open={iconMenu.isOpen()} target={iconMenu.target()} placement={iconMenu.placement()} onClose={iconMenu.close}>
                        <PaperContextMenuItem
                            icon="image"
                            onClick={() => {
                                iconMenu.close();
                                iconPicker.click();
                            }}
                        >
                            {t("overview.changeIconItem")}
                        </PaperContextMenuItem>
                        <PaperContextMenuItem icon="delete" danger disabled={icon() === null} onClick={() => void removeIcon()}>
                            {t("overview.removeIconItem")}
                        </PaperContextMenuItem>
                    </PaperContextMenu>
                    <input
                        ref={iconPicker}
                        type="file"
                        accept="image/*"
                        hidden
                        onChange={(e) => {
                            void changeIcon(e.currentTarget.files?.[0]);
                            e.currentTarget.value = "";
                        }}
                    />
                </>
            }
            detail={
                <PaperFlex direction="row" gap="half" align="center">
                    <MotdPreview motd={serverMotd()} />
                    <PaperButton size="tiny"
                        icon
                        onClick={() => setMotdOpen(true)}
                        title={t("overview.editMotd")}
                        aria-label={t("overview.editMotd")}>
                        edit
                    </PaperButton>
                </PaperFlex>
            }
            software={SOFTWARE_NAMES[minecraftSoftware(serverSoftware())] || minecraftSoftware(serverSoftware())}
        >
            <Show when={restriction()}>
                <PaperQuote variant="warning" icon="lock" title={t("overview.whitelistOnTitle")}>
                    <PaperFlex direction="column" gap="half">
                        <span>
                            {restriction() === "operators-only"
                                ? t("overview.whitelistOperatorsOnly")
                                : t("overview.whitelistNobody")}{" "}
                            {t("overview.whitelistAdvice")}
                        </span>
                        <PaperFlex direction="row" gap="half">
                            <Show when={props.hasPlayersTab}>
                                <PaperButton onClick={() => props.onOpenTab("players")}>{t("overview.addPlayers")}</PaperButton>
                            </Show>
                            <PaperButton onClick={() => props.onOpenTab("options")}>{t("overview.openOptions")}</PaperButton>
                        </PaperFlex>
                    </PaperFlex>
                </PaperQuote>
            </Show>

            <Show when={whitelist.error()}>
                {(err) => (
                    <PaperError
                        title={t("overview.whitelistFailedTitle")}
                        error={err()}
                        action={{ label: t("overview.tryAgain"), disabled: whitelist.loading(), onClick: () => void whitelist.reload() }}
                    />
                )}
            </Show>
            <Show when={iconRead.error()}>
                {(err) => (
                    <PaperError
                        title={t("overview.iconReadFailedTitle")}
                        error={err()}
                        action={{ label: t("overview.tryAgain"), disabled: iconRead.loading(), onClick: () => void iconRead.reload() }}
                    />
                )}
            </Show>

            <MotdEditor
                open={motdOpen()}
                onClose={() => setMotdOpen(false)}
                dialect={minecraftMotd}
                title={t("overview.motdTitle")}
                source="server.properties"
                load={async () => (await readServerPropertiesStrict(files)).motd ?? DEFAULT_MOTD}
                save={async (motd) => {
                    await calls.writeServerProperties({ values: { motd } });
                    await loadServerConfig();
                }}
            />
        </ServerOverview>
    );
}
