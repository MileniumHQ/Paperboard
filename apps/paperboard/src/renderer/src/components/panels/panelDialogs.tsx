import { createMemo, createSignal } from "solid-js";
import { showError, useContextMenuState } from "@mileniumhq/paperui";
import { panelsApi, type ComputerIcon, type PanelItem } from "@mileniumhq/paperapi";
import type { ComputerInfo } from "../../lib/shell";
import { reached } from "../launcher/launcherPanels";
import DisablePanelModal, { type DisableTarget } from "./DisablePanelModal";
import EnablePanelModal from "./EnablePanelModal";
import PanelContextMenu from "./PanelContextMenu";
import RemovePanelModal, { type RemoveTarget } from "./RemovePanelModal";
import { t } from "../../../../shared/lang";

/** A panel's copy on one computer. */
export interface PanelPlace {
    computerId: string;
    /** the computer's */
    name: string;
    /** the computer as a sentence names it ("Studio", "this computer"), or nothing with one computer */
    on: string;
    icon: ComputerIcon;
    connected: boolean;
    disabled: boolean;
    panel: PanelItem;
}

export interface PanelDialogsOptions {
    computers: () => ComputerInfo[];
    panelsByComputer: () => Record<string, PanelItem[]>;
    restartPanel: (compId: string, panelId: string) => Promise<void>;
    /** the panel's pages with unsaved work have their say; false when one chose to stay */
    mayClosePanels: (keys: string[]) => Promise<boolean>;
    openPanel: (compId: string, panelId: string) => void;
    /** the panel is gone from a computer, or disabled there */
    onGone: (compId: string, panelId: string) => void;
    refreshPanels: (compId: string) => Promise<void>;
}

// A panel's right-click menu, and what it and a disabled panel open.
// `Dialogs` renders them; the rest opens them.
export function createPanelDialogs(options: PanelDialogsOptions) {
    const menu = useContextMenuState();
    const [menuPanel, setMenuPanel] = createSignal<RemoveTarget | null>(null);
    const [removeTarget, setRemoveTarget] = createSignal<RemoveTarget | null>(null);
    const [disableTarget, setDisableTarget] = createSignal<DisableTarget | null>(null);
    const [enablePlace, setEnablePlace] = createSignal<PanelPlace | null>(null);

    const several = () => options.computers().length > 1;
    const placesOf = (panelId: string, first: string): PanelPlace[] =>
        options.computers()
            .flatMap((computer): PanelPlace[] => {
                const panel = options.panelsByComputer()[computer.id]?.find((p) => p.id === panelId);
                if (!panel) return [];
                // This Computer, until it is given a name, is this computer
                const on = several() ? (computer.name === "This Computer" ? t("panels.thisComputer") : computer.name) : "";
                return [{ computerId: computer.id, name: computer.name, on, icon: computer.icon, connected: reached(computer), disabled: panel.disabled === true, panel: { ...panel } }];
            })
            .sort((a, b) => Number(b.computerId === first) - Number(a.computerId === first));
    const places = createMemo<PanelPlace[]>((last) => {
        const target = menuPanel();
        return target ? placesOf(target.panel.id, target.compId) : last;
    }, []);
    const openPanelMenu = (compId: string, panel: PanelItem, e: MouseEvent) => {
        setMenuPanel({ compId, panel });
        menu.openAtMouse(e);
    };
    const openEnable = (compId: string, panelId: string) => {
        const place = placesOf(panelId, compId)[0];
        if (place) setEnablePlace(place);
    };

    const restart = () => {
        const target = menuPanel();
        if (!target) return;
        menu.close();
        void options.restartPanel(target.compId, target.panel.id);
    };

    const keyOf = (place: PanelPlace) => `${place.computerId}::${place.panel.id}`;
    const setEnabled = async (place: PanelPlace, enabled: boolean, stop = false) => {
        const { held } = await panelsApi.setEnabled(place.panel.id, enabled, place.computerId, { stop });
        if (held) return held.length;
        if (!enabled) options.onGone(place.computerId, place.panel.id);
        await options.refreshPanels(place.computerId);
        return 0;
    };
    const toggle = async (place: PanelPlace) => {
        menu.close();
        const { name } = place.panel;
        try {
            if (place.disabled) await setEnabled(place, true);
            else if (await options.mayClosePanels([keyOf(place)])) {
                const running = await setEnabled(place, false);
                if (running > 0) setDisableTarget({ place, running });
            }
        } catch (err) {
            showError(
                place.disabled
                    ? (place.on ? t("panels.enableFailedOn", { name, computer: place.on }) : t("panels.enableFailed", { name }))
                    : (place.on ? t("panels.disableFailedOn", { name, computer: place.on }) : t("panels.disableFailed", { name })),
                err,
            );
        }
    };

    const requestRemove = async () => {
        const target = menuPanel();
        if (!target) return;
        menu.close();
        if (await options.mayClosePanels(placesOf(target.panel.id, target.compId).map(keyOf))) setRemoveTarget(target);
    };

    const Dialogs = () => (
        <>
            <PanelContextMenu
                menu={menu}
                places={places()}
                onClose={() => {
                    menu.close();
                    setMenuPanel(null);
                }}
                onRestart={restart}
                onToggle={(place) => void toggle(place)}
                onRemove={() => void requestRemove()}
            />
            <RemovePanelModal
                target={removeTarget()}
                computers={options.computers()}
                onClose={() => setRemoveTarget(null)}
                onRemoved={async (compId, panelId) => {
                    options.onGone(compId, panelId);
                    await options.refreshPanels(compId);
                }}
            />
            <DisablePanelModal
                target={disableTarget()}
                onClose={() => setDisableTarget(null)}
                onDisable={async (place) => void (await setEnabled(place, false, true))}
            />
            <EnablePanelModal
                place={enablePlace()}
                onClose={() => setEnablePlace(null)}
                onEnable={async (place) => {
                    await setEnabled(place, true);
                    options.openPanel(place.computerId, place.panel.id);
                }}
            />
        </>
    );

    return { openPanelMenu, openEnable, Dialogs };
}
