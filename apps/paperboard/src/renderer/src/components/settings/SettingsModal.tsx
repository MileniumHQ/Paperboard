import { createMemo, For, Match, Show, Switch } from "solid-js";
import { createPaperCompact, PaperFlex, PaperMenu, PaperMenuItem, PaperModal, PaperPage } from "@mileniumhq/paperui";
import { isBrowserShell, type ComputerInfo } from "../../lib/shell";
import BackupLocations from "../backups/BackupLocations";
import ComputerSettings from "../computer/ComputerSettings";
import type { AppSettingsPage } from "./appSettingsPage";
import AppearanceSettings from "./AppearanceSettings";
import GeneralSettings, { hasGeneral } from "./GeneralSettings";
import ComputersSettings from "./ComputersSettings";
import PanelPermissionSettings from "./PanelPermissionSettings";
import EndpointsSettings from "./EndpointsSettings";
import type { PanelItem } from "@mileniumhq/paperapi";
import HelpSettings from "./HelpSettings";
import UpdatesSettings from "./UpdatesSettings";
import styles from "./SettingsModal.module.css";

export type SettingsSection = "general" | "appearance" | "updates" | "computers" | "backups" | "endpoints" | "permissions" | "help";

/** where Settings is: a section, and on Computers the one whose info shows */
export interface SettingsPlace {
    section: SettingsSection;
    computerId?: string;
}

const SECTIONS: { id: SettingsSection; title: string; icon: string }[] = [
    { id: "general", title: "General", icon: "tune" },
    { id: "appearance", title: "Appearance", icon: "palette" },
    { id: "updates", title: "Updates", icon: "update" },
    { id: "computers", title: "Computers", icon: "devices" },
    { id: "backups", title: "Backups", icon: "backup" },
    { id: "endpoints", title: "Endpoints", icon: "link" },
    { id: "permissions", title: "Permissions", icon: "privacy_tip" },
    { id: "help", title: "Help", icon: "help" },
];

export default function SettingsModal(props: {
    open: boolean;
    onClose: () => void;
    place: SettingsPlace;
    onPlace: (place: SettingsPlace) => void;
    /** Paperboard's own settings */
    app: AppSettingsPage;
    computers: readonly ComputerInfo[];
    /** a panel's name, for the permissions you've given panels; absent where there are none to change */
    panelName?: (panelId: string) => string;
    /** the computer whose endpoints Settings changes: the one this app runs with */
    endpointsComputer: string;
    /** an installed panel on that computer, for its name and icon */
    endpointsPanel: (panelId: string) => PanelItem | undefined;
    compact?: boolean;
    onAddComputer: () => void;
    onRemoveComputer: (id: string) => void;
    onRenameComputer: (id: string) => void;
    onShowCode?: () => Promise<boolean>;
}) {
    // the menu becomes a strip above the page
    const narrow = createPaperCompact();
    const has = (id: SettingsSection): boolean => {
        // browser mode runs no updates and leaves permissions to the browser, and a phone doesn't update itself
        if (id === "permissions") return props.panelName !== undefined && !isBrowserShell();
        if (id === "updates") return !props.compact && !isBrowserShell();
        return id !== "general" || hasGeneral(props.app);
    };
    const sections = createMemo(() => SECTIONS.filter((section) => has(section.id)));
    // a section this host doesn't have, or a computer that was removed, is left
    const section = () => sections().find((s) => s.id === props.place.section) ?? sections()[0]!;
    const computer = createMemo(() => (section().id === "computers" ? props.computers.find((c) => c.id === props.place.computerId) : undefined));
    const toList = () => props.onPlace({ section: "computers" });

    return (
        <PaperModal
            open={props.open}
            onClose={() => props.onClose()}
            title="Settings"
            crumbs={computer() ? [section().title, computer()!.name] : [section().title]}
            onSelectCrumb={(index) => props.onPlace({ section: index < 0 ? "general" : section().id })}
            onBack={computer() ? toList : undefined}
            size="full"
            noPadding
        >
            <PaperFlex class={styles.layout} direction={narrow() ? "column" : "row"} minHeight={0}>
                <PaperMenu
                    name="settings-sections"
                    aria-label="Settings"
                    horizontal={narrow()}
                    value={section().id}
                    onValueChange={(id) => props.onPlace({ section: id as SettingsSection })}
                >
                    <For each={sections()}>{(s) => <PaperMenuItem value={s.id} icon={s.icon}>{s.title}</PaperMenuItem>}</For>
                </PaperMenu>
                <PaperFlex flex minWidth={0} minHeight={0} scrollable="y">
                    <Switch>
                        <Match when={section().id === "general"}>
                            <GeneralSettings page={props.app} />
                        </Match>
                        <Match when={section().id === "appearance"}>
                            <AppearanceSettings page={props.app} />
                        </Match>
                        <Match when={section().id === "updates"}>
                            <UpdatesSettings compact={props.compact} />
                        </Match>
                        <Match when={section().id === "computers"}>
                            <Show
                                when={computer()?.id}
                                keyed
                                fallback={
                                    <ComputersSettings
                                        computers={props.computers}
                                        compact={props.compact}
                                        onInfo={(computerId) => props.onPlace({ section: "computers", computerId })}
                                        onRemove={props.onRemoveComputer}
                                        onAdd={props.onAddComputer}
                                        onShowCode={props.onShowCode}
                                    />
                                }
                            >
                                {(id) => <ComputerSettings computer={computer()} compact={props.compact} shown={props.open} onForget={() => props.onRemoveComputer(id)} onChangeName={() => props.onRenameComputer(id)} onSetUpAgain={props.onAddComputer} />}
                            </Show>
                        </Match>
                        <Match when={section().id === "backups"}>
                            <BackupLocations computers={props.computers} compact={props.compact} shown={props.open} />
                        </Match>
                        <Match when={section().id === "endpoints"}>
                            {/* the desktop app's own folder: a browser tab runs no app here to restart */}
                            <EndpointsSettings
                                computerId={props.endpointsComputer}
                                panel={props.endpointsPanel}
                                compact={props.compact}
                                folder={!isBrowserShell()}
                            />
                        </Match>
                        <Match when={section().id === "permissions"}>
                            <PaperPage padding={props.compact ? "full" : undefined}>
                                <PanelPermissionSettings panelName={props.panelName!} />
                            </PaperPage>
                        </Match>
                        <Match when={section().id === "help"}>
                            <HelpSettings compact={props.compact} />
                        </Match>
                    </Switch>
                </PaperFlex>
            </PaperFlex>
        </PaperModal>
    );
}
