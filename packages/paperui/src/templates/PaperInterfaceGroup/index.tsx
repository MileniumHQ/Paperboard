import styles from "./index.module.css";
import { createContext, onCleanup, useContext, Show, splitProps, type JSX, type ParentProps } from "solid-js";
import { PaperPage, type PaperPageWidth } from "../PaperPage";
import { PaperPanelNavContext, usePaperPanel } from "../../contexts/panel";
import { PaperSlidePage } from "../PaperSlidePage";
import { createPlace } from "../../utils/places";
import { cx } from "../../utils/cx";

const InterfaceGroupContext = createContext<() => string | number>();

export interface PaperInterfaceGroupProps extends JSX.HTMLAttributes<HTMLDivElement> {
    value: string | number;
}

/** how an active item hosts its content */
export type PaperInterfaceItemVariant = "page" | "fill" | "full" | "centered" | "plain";

export interface PaperInterfaceItemProps extends JSX.HTMLAttributes<HTMLDivElement> {
    value: string | number;
    /**
     * page (default): centered PaperPage column, item scrolls
     * fill: the page column at the item's full height; its content takes
     *   the space and scrolls itself (consoles, chat, file browsers)
     * full: edge to edge, no padding, item clips (canvas-style tabs)
     * centered: content centered in the item, item scrolls
     * plain: raw item, the author composes
     */
    variant?: PaperInterfaceItemVariant;
    /** the page column's width, for the page and fill variants */
    width?: PaperPageWidth;
}

export function PaperInterfaceGroup(props: ParentProps<PaperInterfaceGroupProps>) {
    const panel = usePaperPanel();
    const [local, rest] = splitProps(props, ["value", "class", "classList", "children"]);

    const className = () =>
        cx(
            styles.PaperInterfaceGroup,
            panel?.inPanel ? styles.inPanel : "",
            local.class,
        );

    // a phone-width PaperPanel: the group is the page its menu opens
    const entry = () => panel?.entry?.(local.value);
    // the panel reopens what this shows when it narrows into the phone layout
    const unregisterShown = panel?.registerShown?.(() => local.value);
    if (unregisterShown) onCleanup(unregisterShown);
    // beside the menu, a tab is where the person is but not left for anywhere
    createPlace({
        open: () => (panel?.compact?.() ? Boolean(panel.pageOpen?.()) : entry() !== undefined),
        title: () => entry()?.title() ?? "",
        onBack: () => panel?.closePage?.(),
        canBack: () => Boolean(panel?.compact?.()),
    });

    return (
        <InterfaceGroupContext.Provider value={() => local.value}>
            <PaperSlidePage
                enabled={Boolean(panel?.compact?.())}
                open={Boolean(panel?.pageOpen?.())}
                place={false}
                title={entry()?.title() ?? ""}
                icon={entry()?.icon}
                onBack={() => panel?.closePage?.()}
            >
                {/* a list in here is content, not the panel's navigation */}
                <PaperPanelNavContext.Provider value={false}>
                    <div {...rest} class={className()} classList={local.classList}>
                        {local.children}
                    </div>
                </PaperPanelNavContext.Provider>
            </PaperSlidePage>
        </InterfaceGroupContext.Provider>
    );
}

export function PaperInterfaceItem(props: ParentProps<PaperInterfaceItemProps>) {
    const activeValue = useContext(InterfaceGroupContext);
    const [local, rest] = splitProps(props, [
        "value",
        "variant",
        "width",
        "class",
        "classList",
        "children",
    ]);

    const variant = () => local.variant ?? "page";
    const hostsPage = () => variant() === "page" || variant() === "fill";

    const className = () =>
        cx(styles.PaperInterfaceItem, styles[variant()], local.class);

    return (
        <Show when={activeValue?.() === local.value}>
            <div {...rest} class={className()} classList={local.classList}>
                <Show when={hostsPage()} fallback={local.children}>
                    <PaperPage width={local.width} fullHeight={variant() === "fill" || undefined}>
                        {local.children}
                    </PaperPage>
                </Show>
            </div>
        </Show>
    );
}

export const PaperInterfaceStep = PaperInterfaceItem;
