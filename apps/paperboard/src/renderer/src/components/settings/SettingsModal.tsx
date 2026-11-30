import { createMemo, For, Match, Show, Switch, type ComponentProps } from "solid-js";
import { createPaperCompact, PaperFlex, PaperMenu, PaperMenuItem, PaperModal, PaperPage } from "@mileniumhq/paperui";
import { isBrowserShell, type ComputerInfo } from "../../lib/shell";
import ComputerSettings from "../computer/ComputerSettings";
import GeneralSettings from "./GeneralSettings";
import ComputersSettings from "./ComputersSettings";
import PanelPermissionSettings from "./PanelPermissionSettings";
import HelpSettings from "./HelpSettings";
import styles from "./SettingsModal.module.css";

export type SettingsSection = "general" | "computers" | "permissions" | "help";

/** where Settings is: a section, and on Computers the one whose info shows */
export interface SettingsPlace {
    section: SettingsSection;
    computerId?: string;
}

const SECTIONS: { id: SettingsSection; title: string; icon: string }[] = [
    { id: "general", title: "General", icon: "tune" },
    { id: "computers", title: "Computers", icon: "devices" },
    { id: "permissions", title: "Permissions", icon: "privacy_tip" },
    { id: "help", title: "Help", icon: "help" },
];

export default function SettingsModal(props: {
    open: boolean;
    onClose: () => void;
    place: SettingsPlace;
    onPlace: (place: SettingsPlace) => void;
    general: ComponentProps<typeof GeneralSettings>;
    computers: readonly ComputerInfo[];
    /** a panel's name, for the permissions you've given panels; absent where there are none to change */
    panelName?: (panelId: string) => string;
    compact?: boolean;
    onAddComputer: () => void;
    onRemoveComputer: (id: string) => void;
    onRenameComputer: (id: string) => void;
    onShowCode?: () => Promise<boolean>;
}) {
    // the menu becomes a strip above the page
    const narrow = createPaperCompact();
    // browser mode: the browser keeps its own permissions
    const sections = createMemo(() => SECTIONS.filter((section) => section.id !== "permissions" || (props.panelName && !isBrowserShell())));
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
                            <GeneralSettings {...props.general} />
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
                                {(id) => <ComputerSettings computer={computer()} shown={props.open} onForget={() => props.onRemoveComputer(id)} onChangeName={() => props.onRenameComputer(id)} />}
                            </Show>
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
