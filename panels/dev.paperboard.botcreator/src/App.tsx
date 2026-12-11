// Bot Creator opens on its bots, like Blocks on its projects; opening one
// shows its pages. A bot deleted while it is open returns here. On a phone
// the bot's pages are another menu: they slide in over the list, and back
// (the button, the swipe) returns to it.
import { createEffect, createMemo, createSignal, on, Show, untrack } from "solid-js";
import {
    PaperComputerAway,
    PaperFlex,
    PaperPanel,
    PaperList,
    PaperListItem,
    PaperListLabel,
    PaperInterfaceGroup,
    PaperInterfaceItem,
    PaperSlidePage,
    computerAway,
    sameData,
    createHostBars,
    createPaperCompact,
} from "@mileniumhq/paperui";
import BotsHome from "./components/BotsHome";
import Overview from "./components/Overview";
import Commands from "./components/Commands";
import Servers from "./components/Servers";
import Invite from "./components/Invite";
import Configuration from "./components/Configuration";
import Setup from "./components/Setup";
import { BotContext, botOn } from "./client";
import { createBots, keyOf, PANEL_NAME, type BotRef, type BotsState, type PlacedBot } from "./state";
import { BotAvatar } from "./picture";
import { t } from "./lang";
import type { Platform } from "./platforms";
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";

// the menu entry that leaves the bot for the home screen
const HOME_ENTRY = "home";

function BotView(props: { opened: string; bots: BotsState; compact: boolean; onHome: () => void }) {
    const [activeTab, setActiveTab] = createSignal("overview");
    const hostBars = createHostBars();
    // the bot as the service last announced it; the view closes before it is gone
    const bot = createMemo<PlacedBot>((last) => props.bots.find(props.opened) ?? last!);
    const service = botOn(untrack(bot).computer);
    const away = createMemo(() => computerAway(props.bots.computer(bot().computer), PANEL_NAME), null, { equals: sameData });

    return (
        <BotContext.Provider value={service}>
        <PaperComputerAway why={away()} leave={props.compact || hostBars() ? undefined : { label: t("app.allBots"), onClick: () => props.onHome() }}>
        <PaperPanel>
            <PaperList
                variant="menu"
                name="botMenu"
                value={activeTab()}
                onValueChange={(val) => {
                    if (val === HOME_ENTRY) props.onHome();
                    else setActiveTab(String(val));
                }}
            >
                {/* on a phone the page's own bar goes back, and says whose bot this is, as the app's does */}
                <Show when={!props.compact && !hostBars()}>
                    <PaperListItem value={HOME_ENTRY} icon="arrow_back">
                        {t("app.allBots")}
                    </PaperListItem>
                    <PaperListLabel>{bot().name}</PaperListLabel>
                </Show>
                <PaperListItem value="overview" icon="dashboard">
                    {t("app.tabs.overview")}
                </PaperListItem>
                <PaperListItem value="commands" icon="terminal">
                    {t("app.tabs.commands")}
                </PaperListItem>
                {/* servers and invite links are Discord's */}
                <Show when={bot().platform === "discord"}>
                    <PaperListItem value="servers" icon="dns">
                        {t("app.tabs.servers")}
                    </PaperListItem>
                    <PaperListItem value="invite" icon="person_add">
                        {t("app.tabs.invite")}
                    </PaperListItem>
                </Show>
                <PaperListItem value="config" icon="settings">
                    {t("app.tabs.configuration")}
                </PaperListItem>
            </PaperList>

            <PaperInterfaceGroup value={activeTab()}>
                <PaperInterfaceItem value="overview">
                    <Overview bot={bot} onSetEnabled={(enabled) => props.bots.setEnabled(bot(), enabled)} />
                </PaperInterfaceItem>
                <PaperInterfaceItem value="commands">
                    <Commands bot={bot} />
                </PaperInterfaceItem>
                <Show when={bot().platform === "discord"}>
                    <PaperInterfaceItem value="servers">
                        <Servers bot={bot} />
                    </PaperInterfaceItem>
                    <PaperInterfaceItem value="invite">
                        <Invite bot={bot} />
                    </PaperInterfaceItem>
                </Show>
                <PaperInterfaceItem value="config">
                    <Configuration bot={bot} onReplaceToken={props.bots.replaceToken} onDelete={props.bots.remove} />
                </PaperInterfaceItem>
            </PaperInterfaceGroup>
        </PaperPanel>
        </PaperComputerAway>
        </BotContext.Provider>
    );
}

export default function App() {
    const bots = createBots();
    const compact = createPaperCompact();
    const [opened, setOpened] = createSignal<string | null>(null);
    // whether the open bot has been in the list, so that leaving it means
    // it was deleted rather than not announced yet: a bot just added is
    // opened before the service's list, a moment later, shows it
    let listed = false;
    const open = (bot: BotRef) => {
        listed = false;
        setOpened(keyOf(bot));
    };

    createEffect(on(() => {
        const id = opened();
        return id ? Boolean(bots.find(id)) : null;
    }, (known) => {
        if (known) listed = true;
        else if (known === false && listed) setOpened(null);
    }));

    // the bot being shown: opened, and known to the service
    const shown = () => {
        const id = opened();
        return id && bots.find(id) ? id : null;
    };
    // On a phone the page stays mounted while it slides away, so it needs a
    // bot to show until it has gone: the last one shown, for as long as it
    // exists. On a computer the page is only there while it is open.
    const [lastShown, setLastShown] = createSignal<string | null>(null);
    createEffect(on(shown, (id) => {
        if (id) setLastShown(id);
    }));
    const pageBot = () => {
        const id = compact() ? lastShown() : shown();
        return id && bots.find(id) ? id : null;
    };
    const listShown = () => compact() || !shown();

    // the platform whose setup fills the panel, once New bot has asked
    const [setting, setSetting] = createSignal<Platform | null>(null);

    return (
        <PaperFlex fullWidth fullHeight overflow="hidden">
            <Show when={setting()} keyed fallback={<Show when={listShown()}><BotsHome bots={bots} onOpen={open} onNew={setSetting} /></Show>}>
                {(platform) => (
                    <Setup
                        platform={platform}
                        bots={bots}
                        onAdded={(bot) => {
                            setSetting(null);
                            open(bot);
                        }}
                        onCancel={() => setSetting(null)}
                    />
                )}
            </Show>
            <PaperSlidePage
                enabled={compact()}
                open={shown() !== null}
                title={(pageBot() && bots.find(pageBot()!)?.name) || ""}
                icon={<BotAvatar size="small" bot={pageBot() ? bots.find(pageBot()!) : undefined} />}
                onBack={() => setOpened(null)}
            >
                <Show when={pageBot()} keyed>
                    {(key) => <BotView opened={key} bots={bots} compact={compact()} onHome={() => setOpened(null)} />}
                </Show>
            </PaperSlidePage>
        </PaperFlex>
    );
}
