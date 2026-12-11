import { createContext, useContext } from "solid-js";

/** what a navigation item shows in the phone layout's page bar */
export interface PaperPanelEntry {
    title: () => string;
    /** a Material icon name; element icons can't be shown twice */
    icon?: string;
}

/**
 * Set by PaperPanel. Its navigation list and PaperInterfaceGroup adapt to it, so a
 * panel author composes the two components inside a PaperPanel and writes no
 * layout styles at all.
 *
 * Narrower than a phone's width (compact), the navigation fills the panel and the
 * picked item's interface slides in over it as a page with a back bar.
 */
export interface PaperPanelContextValue {
    inPanel: boolean;
    /** the phone layout: navigation as the whole panel, interface as a page */
    compact?: () => boolean;
    /** compact only: whether the interface page is showing */
    pageOpen?: () => boolean;
    openPage?: () => void;
    closePage?: () => void;
    /** navigation items announce their title and icon for the page bar */
    registerEntry?: (value: string | number, entry: PaperPanelEntry) => () => void;
    entry?: (value: string | number) => PaperPanelEntry | undefined;
    /** the interface group announces the value it shows */
    registerShown?: (value: () => string | number) => () => void;
}

export const PaperPanelContext = createContext<PaperPanelContextValue>();

export function usePaperPanel() {
    return useContext(PaperPanelContext);
}

/**
 * True beside a PaperPanel's interface group, where a vertical list is the
 * panel's navigation; false inside the group, where a list is content.
 */
export const PaperPanelNavContext = createContext(false);
