import styles from "./index.module.css";
import {
    children,
    createContext,
    createEffect,
    createSignal,
    useContext,
    on,
    onCleanup,
    onMount,
    splitProps,
    Show,
    type ParentProps,
    type JSX,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { PaperButton } from "../PaperButton";
import { PaperIcon } from "../PaperIcon";
import { PaperLoader } from "../PaperLoader";
import { PaperText, type PaperTextProps } from "../PaperText";
import {
    SelectionProvider,
    SelectionRadioInput,
    useSelectionItem,
    type SelectionProviderProps,
} from "../contexts/selection";
import { PaperPanelNavContext, usePaperPanel } from "../../contexts/panel";
import type { LoaderStatus, PaperBackgroundSurface } from "../../types";
import { resolveBackground } from "../../utils/theme";
import { callEventHandler } from "../../utils/events";
import { createReorder } from "../shared/reorder";
import { HOLD_MS } from "../../utils/touchHold";
import { mergeStyle } from "../../utils/style";
import { cx } from "../../utils/cx";
import { t } from "../../lang";

export interface PaperListItemCloseEvent {
    value: string | number;
    nativeEvent: MouseEvent;
    preventDefault: () => void;
    defaultPrevented: boolean;
}

// a list that only shows things has nothing to choose, so it needs no name
export type PaperListProps = (
    | (SelectionProviderProps & { selectable?: true })
    | (Partial<SelectionProviderProps> & { selectable: false })
) &
    JSX.HTMLAttributes<HTMLDivElement> & {
        direction?: "horizontal" | "vertical";
        horizontal?: boolean;
        /**
         * separated (default): square rows split by lines on an inset well,
         * the chosen one filled with a tint of primary, or underlined in a
         * tab strip. For lists of things:
         * servers, files, players. menu: rounded entries with no lines, the
         * chosen one filled with a tint of primary. For navigation: a
         * panel's sidebar, a site's sections, a tab strip.
         */
        variant?: "separated" | "menu";
        reorderable?: boolean;
        onReorder?: (newOrderValues: (string | number)[]) => void;
        onBeforeItemClose?: (
            event: PaperListItemCloseEvent,
        ) => boolean | Promise<boolean> | void;
        onItemClose?: (event: PaperListItemCloseEvent) => void;
        onItemClosed?: (value: string | number) => void;
        borderless?: boolean;
        /**
         * The list is its own card: full width, its own height, bordered,
         * rounded and clipped. For a list that shares its container with other
         * content (a title, a form). A list that is all its container holds
         * fills it instead, with no padding around it and no border of its own
         * (fullWidth, borderless). Default false.
         */
        standalone?: boolean;
        /**
         * Inside a host that already frames it (a sidebar of your own, a
         * card): no border, no surface, no scrolling of its own, the host's
         * width, and only as tall as its rows, so it can sit under a search field or beside
         * another list. Default false.
         */
        embedded?: boolean;
        fullWidth?: boolean;
        fullHeight?: boolean;
        flex?: boolean | number | JSX.CSSProperties["flex"];
        scrollable?: boolean | "x" | "y";
        /** the list's surface; inset by default, transparent inside a card
         *  that already provides one */
        background?: PaperBackgroundSurface | "transparent";
        /**
         * false: the list only shows things (what is updating, what
         * happened). Its items can't be chosen, so they don't highlight or
         * take a selection bar; their actions still work. Default true.
         */
        selectable?: boolean;
        /**
         * Smaller rows with a smaller icon, for a dense sidebar (a vertical
         * tab strip). Default false.
         */
        compact?: boolean;
        /**
         * A list of buttons, like a phone's navigation list: pressing an item
         * still chooses it (onValueChange, the item's onClick), but no item
         * stays highlighted, because what it opens covers the list. The
         * arrow keys move focus without choosing. Default false.
         */
        buttons?: boolean;
    };

interface PaperListContextType {
    isSelectable: () => boolean;
    isButtons: () => boolean;
    isMenu: () => boolean;
    isPanelNav: () => boolean;
    isReorderable: () => boolean;
    hasActiveDrag: () => boolean;
    isDropping: () => boolean;
    isItemDragging: (value: string | number) => boolean;
    handlePointerDown: (value: string | number, e: PointerEvent) => void;
    getItemStyle: (value: string | number) => JSX.CSSProperties;
    containerRef: () => HTMLDivElement | undefined;
    onBeforeItemClose?: (
        event: PaperListItemCloseEvent,
    ) => boolean | Promise<boolean> | void;
    onItemClose?: (event: PaperListItemCloseEvent) => void;
    onItemClosed?: (value: string | number) => void;
}

const PaperListContext = createContext<PaperListContextType>();
// how deep in sections an item sits; each level indents it by a gap
const ListLevelContext = createContext(0);

export function usePaperListContext() {
    return useContext(PaperListContext);
}

const levelStyle = (level: number, style: JSX.CSSProperties | string | undefined) =>
    mergeStyle({ "--list-indent-level": level }, style);

export function PaperList(props: ParentProps<PaperListProps>) {
    let containerRef: HTMLDivElement | undefined;

    const [local, rest] = splitProps(props, [
        "name",
        "value",
        "defaultValue",
        "onValueChange",
        "multiple",
        "values",
        "defaultValues",
        "onValuesChange",
        "direction",
        "horizontal",
        "variant",
        "reorderable",
        "onReorder",
        "onBeforeItemClose",
        "onItemClose",
        "onItemClosed",
        "borderless",
        "standalone",
        "embedded",
        "fullWidth",
        "fullHeight",
        "flex",
        "scrollable",
        "background",
        "selectable",
        "compact",
        "buttons",
        "class",
        "classList",
        "style",
        "children",
    ]);

    const panel = usePaperPanel();
    const inNavSlot = useContext(PaperPanelNavContext);

    const isMenu = () => local.variant === "menu";
    const isSelectable = () => local.selectable ?? true;
    const isHorizontal = () =>
        local.direction === "horizontal" || Boolean(local.horizontal);
    // a vertical list beside a PaperPanel's interface group is the panel's
    // navigation: at phone width it fills the panel and its entries open pages
    const isPanelNav = () => inNavSlot && !isHorizontal() && !local.embedded;
    const isPhoneNav = () => isPanelNav() && Boolean(panel?.compact?.());
    const isCompact = () => (local.compact ?? false) && !isPhoneNav();
    const isReorderable = () => local.reorderable ?? false;
    // Tabs scroll rather than compress: by default a list owns the overflow
    // on its layout axis. Set scrollable={false} for the old shrink-to-fit
    // behavior, or "x"/"y" to force an axis. An embedded list leaves
    // scrolling to its host.
    const isScrollable = () => local.scrollable ?? !local.embedded;

    const reorder = createReorder({
        container: () => containerRef,
        itemSelector: ":scope > [data-value]:not([data-fixed])",
        valueAttribute: "data-value",
        horizontal: isHorizontal,
        onReorder: () => local.onReorder,
    });

    const handlePointerDown = (value: string | number, e: PointerEvent) => {
        if (isReorderable()) reorder.start(value, e, e.pointerType === "touch" && !isHorizontal() ? { holdMs: HOLD_MS } : {});
    };

    // the click that ends a drag lands on an item; it must not select it or
    // reach the item's onClick, so it stops on its way down, before either
    const swallowDragClick = (e: MouseEvent) => {
        if (reorder.justDragged()) {
            e.preventDefault();
            e.stopPropagation();
        }
    };
    // a finger scrolls a vertical list until it has held an item; only a
    // non-passive listener there when the touch starts can stop the scroll
    const holdScroll = (e: TouchEvent) => {
        if (reorder.blocksScroll() && e.cancelable) e.preventDefault();
    };
    onMount(() => {
        containerRef!.addEventListener("click", swallowDragClick, true);
        containerRef!.addEventListener("touchmove", holdScroll, { passive: false });
        onCleanup(() => {
            containerRef!.removeEventListener("click", swallowDragClick, true);
            containerRef!.removeEventListener("touchmove", holdScroll);
        });
    });

    const contextValue: PaperListContextType = {
        isSelectable,
        // at phone width the panel's navigation is a list of buttons: what an
        // entry opens covers the list, so none stays highlighted
        isButtons: () => (local.buttons ?? false) || isPhoneNav(),
        isMenu,
        isPanelNav,
        isReorderable,
        hasActiveDrag: reorder.hasActiveDrag,
        isDropping: reorder.isDropping,
        isItemDragging: reorder.isDragging,
        handlePointerDown,
        getItemStyle: reorder.itemStyle,
        containerRef: () => containerRef,
        // getters: the handlers are read when used, so the list's latest ones run
        get onBeforeItemClose() {
            return local.onBeforeItemClose;
        },
        get onItemClose() {
            return local.onItemClose;
        },
        get onItemClosed() {
            return local.onItemClosed;
        },
    };

    const className = () =>
        cx(
            styles.PaperList,
            isMenu() ? styles.menu : "",
            isHorizontal() ? styles.horizontal : "",
            isReorderable() ? styles.reorderable : "",
            isSelectable() ? "" : styles.static,
            isCompact() ? styles.compact : "",
            isPhoneNav() ? styles.phoneNav : "",
            local.borderless ? styles.borderless : "",
            local.embedded ? styles.embedded : "",
            local.standalone ? styles.standalone : "",
            local.fullWidth ? styles.fullWidth : "",
            local.fullHeight ? styles.fullHeight : "",
            isScrollable() ? styles.scrollable : "",
            local.class,
        );

    const dynamicStyle = () => {
        const extra: JSX.CSSProperties = {};
        if (local.flex !== undefined) {
            extra.flex =
                local.flex === true
                    ? "1 1 0%"
                    : local.flex === false
                      ? "none"
                      : typeof local.flex === "number"
                        ? `${local.flex} ${local.flex} 0%`
                        : local.flex;
        }
        if (local.fullWidth) extra.width = "100%";
        if (local.fullHeight) extra.height = "100%";
        if (local.background) extra.background = resolveBackground(local.background);
        if (isScrollable()) {
            const scrollable = local.scrollable;
            extra.overflow =
                scrollable === "x"
                    ? "auto hidden"
                    : scrollable === "y"
                      ? "hidden auto"
                      : isHorizontal()
                        ? "auto hidden"
                        : "hidden auto";
        }
        return mergeStyle(extra, local.style);
    };

    return (
        <SelectionProvider
            // a list that isn't selectable renders no inputs to name
            name={local.name ?? ""}
            value={local.value}
            defaultValue={local.defaultValue}
            onValueChange={local.onValueChange}
            multiple={local.multiple}
            values={local.values}
            defaultValues={local.defaultValues}
            onValuesChange={local.onValuesChange}
        >
            <PaperListContext.Provider value={contextValue}>
                <ListLevelContext.Provider value={0}>
                    <div
                        ref={containerRef}
                        {...rest}
                        class={className()}
                        classList={local.classList}
                        style={dynamicStyle()}
                        // under an open page, the phone layout's list is out of reach
                        inert={isPhoneNav() && Boolean(panel?.pageOpen?.())}
                    >
                        {local.children}
                    </div>
                </ListLevelContext.Provider>
            </PaperListContext.Provider>
        </SelectionProvider>
    );
}

export type PaperListLabelProps = PaperTextProps;

/** A group label between list items: names the items that follow it. */
export function PaperListLabel(props: ParentProps<PaperListLabelProps>) {
    const [local, rest] = splitProps(props, ["class", "style", "children"]);
    const level = useContext(ListLevelContext);
    return (
        <PaperText
            as="div"
            color="text-subtle"
            size={1}
            weight={600}
            {...rest}
            class={cx(styles.PaperListLabel, local.class)}
            style={levelStyle(level, local.style)}
        >
            {local.children}
        </PaperText>
    );
}

export interface PaperListSectionProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "title"> {
    title: string | JSX.Element;
    icon?: JSX.Element | string;
    defaultOpen?: boolean;
    /** controlled: whether it's open. Pair it with onOpenChange */
    open?: boolean;
    /** a press on the header asks for the other state */
    onOpenChange?: (open: boolean) => void;
    /** false: always open, with no chevron. Default true. */
    collapsible?: boolean;
}

/** A titled group of items that folds away; the items in it indent a step. */
export function PaperListSection(props: ParentProps<PaperListSectionProps>) {
    const [local, rest] = splitProps(props, [
        "title",
        "icon",
        "defaultOpen",
        "open",
        "onOpenChange",
        "collapsible",
        "class",
        "classList",
        "children",
        "style",
    ]);

    const isCollapsible = () => local.collapsible ?? true;
    const [internalOpen, setInternalOpen] = createSignal(local.defaultOpen ?? true);
    const isOpen = () => (local.open !== undefined ? local.open : internalOpen());

    const icon = children(() => local.icon);
    const title = children(() => local.title);

    const toggleOpen = () => {
        if (!isCollapsible()) return;
        const next = !isOpen();
        if (local.open === undefined) setInternalOpen(next);
        local.onOpenChange?.(next);
    };

    const level = useContext(ListLevelContext);

    return (
        <div
            {...rest}
            class={cx(styles.PaperListSection, local.class)}
            classList={local.classList}
            style={levelStyle(level, local.style)}
        >
            <div
                class={styles.sectionHeader}
                onClick={toggleOpen}
                role={isCollapsible() ? "button" : undefined}
                aria-expanded={isCollapsible() ? isOpen() : undefined}
                tabIndex={isCollapsible() ? 0 : undefined}
                onKeyDown={(e) => {
                    if (isCollapsible() && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        toggleOpen();
                    }
                }}
            >
                <div class={styles.sectionTitle}>
                    <Show when={icon()}>
                        {typeof icon() === "string" ? (
                            <PaperIcon class={styles.listIcon} zeroHeight>
                                {icon()}
                            </PaperIcon>
                        ) : (
                            <span class={styles.listIcon}>{icon()}</span>
                        )}
                    </Show>
                    {typeof title() === "string" ? (
                        <PaperText size={2} weight={600}>
                            {title()}
                        </PaperText>
                    ) : (
                        title()
                    )}
                </div>

                <Show when={isCollapsible()}>
                    <PaperIcon
                        class={cx(styles.sectionChevron, isOpen() ? styles.open : "")}
                        zeroHeight
                    >
                        chevron_right
                    </PaperIcon>
                </Show>
            </div>

            <Show when={isOpen()}>
                <ListLevelContext.Provider value={level + 1}>
                    <div class={styles.sectionContent}>{local.children}</div>
                </ListLevelContext.Provider>
            </Show>
        </div>
    );
}

// A press in an item's actions is theirs: it doesn't start a drag, reach the
// item's own handlers, or choose the item. A click on a control in them is
// that control's; one that falls between them would be the item's label's,
// so it is cancelled.
const ACTIVATES = "button, a[href], input, select, textarea, label, summary";
const stopPress = (e: Event) => e.stopPropagation();
const keepClick = (e: MouseEvent) => {
    e.stopPropagation();
    const target = e.target instanceof Element ? e.target : null;
    const control = target?.closest(ACTIVATES);
    if (!control || !(e.currentTarget as Element).contains(control)) e.preventDefault();
};

export interface PaperListItemProps extends Omit<
    JSX.HTMLAttributes<HTMLLabelElement>,
    "onClose" | "onDragOver" | "onDragLeave" | "onDrop"
> {
    value: string | number;
    description?: JSX.Element | string;
    icon?: JSX.Element | string;
    /**
     * A small loader in the icon's place, for an item that is doing
     * something (downloading, installing). It takes the place of icon.
     */
    loaderStatus?: LoaderStatus;
    /** how far the loader has come, 0 to 100 */
    percent?: number;
    /**
     * Trailing controls (for example a menu button), after the item text. A
     * press in them is theirs: it never chooses the item or starts a drag.
     */
    actions?: JSX.Element;
    /** The title wraps onto more lines instead of ending in an ellipsis. */
    wrapTitle?: boolean;
    disabled?: boolean;
    /** how many steps it indents; inside a PaperListSection, one more than the section */
    level?: number;
    /**
     * Renders the item as a link to this URL instead of a choice. The list's
     * value still marks the matching item as the current page
     * (aria-current="page").
     */
    href?: string;
    /** What is dragged over the item, such as createPaperFileViewDropTarget's handlers. */
    onDragOver?: (event: DragEvent) => void;
    onDragLeave?: (event: DragEvent) => void;
    onDrop?: (event: DragEvent) => void;
    /** stays where it is in a reorderable list, and isn't in its order */
    fixed?: boolean;
    closeable?: boolean;
    onBeforeClose?: (
        event: PaperListItemCloseEvent,
    ) => boolean | Promise<boolean> | void;
    onClose?: (event: PaperListItemCloseEvent) => void;
    onClosed?: (value: string | number) => void;
}

/** an item's leading icon, a loader while it works */
function ItemIcon(props: { icon: JSX.Element | string; loaderStatus?: LoaderStatus; percent?: number }) {
    return (
        <Show
            when={props.loaderStatus}
            fallback={
                <Show when={props.icon}>
                    {(glyph) =>
                        typeof glyph() === "string" ? (
                            <PaperIcon class={styles.listIcon} zeroHeight>
                                {glyph()}
                            </PaperIcon>
                        ) : (
                            <span class={styles.listIcon}>{glyph()}</span>
                        )
                    }
                </Show>
            }
        >
            {(status) => (
                <span class={styles.listIcon}>
                    <PaperLoader size="small" loaderStatus={status()} percent={props.percent ?? 0} />
                </span>
            )}
        </Show>
    );
}

export function PaperListItem(props: ParentProps<PaperListItemProps>) {
    const [local, rest] = splitProps(props, [
        "value",
        "description",
        "icon",
        "loaderStatus",
        "percent",
        "actions",
        "wrapTitle",
        "disabled",
        "level",
        "href",
        "onClick",
        "onDragOver",
        "onDragLeave",
        "onDrop",
        "fixed",
        "closeable",
        "onBeforeClose",
        "onClose",
        "onClosed",
        "class",
        "classList",
        "style",
        "children",
    ]);

    const { isSelected } = useSelectionItem(
        () => local.value,
        () => local.disabled,
    );
    const listCtx = usePaperListContext();
    const panel = usePaperPanel();
    const contextLevel = useContext(ListLevelContext);
    const icon = children(() => local.icon);
    const description = children(() => local.description);
    const actions = children(() => local.actions);
    const selectable = () => listCtx?.isSelectable() ?? true;
    const isButtons = () => listCtx?.isButtons() ?? false;
    const isPanelNav = () => listCtx?.isPanelNav() ?? false;
    const isDragging = () => listCtx?.isItemDragging(local.value) ?? false;
    let titleRef: HTMLSpanElement | undefined;

    // the phone layout's page bar names the open entry with its title and icon
    // (after render: the title is read from the rendered label)
    createEffect(on([isPanelNav, () => local.value], ([panelNav, value]) => {
        const register = panel?.registerEntry;
        if (!panelNav || !register) return;
        const unregister = register(value, {
            title: () => titleRef?.textContent?.trim() || String(local.value),
            get icon() {
                const glyph = icon();
                return typeof glyph === "string" ? glyph : undefined;
            },
        });
        onCleanup(unregister);
    }));

    // at phone width, pressing an entry opens its page, the chosen one too
    const openPage = () => {
        if (!local.disabled && isPanelNav() && panel?.compact?.()) panel.openPage?.();
    };

    const isCloseable = () =>
        Boolean(
            local.closeable ||
            local.onClose ||
            local.onBeforeClose ||
            local.onClosed ||
            listCtx?.onItemClose ||
            listCtx?.onBeforeItemClose ||
            listCtx?.onItemClosed,
        );

    const className = () =>
        cx(
            styles.PaperListItem,
            isSelected() && selectable() && !isButtons() ? styles.selected : "",
            isDragging() ? styles.dragging : "",
            listCtx?.isDropping() ? styles.dropping : "",
            listCtx?.hasActiveDrag() && !isDragging() ? styles.isSibling : "",
            local.disabled ? styles.disabled : "",
            local.wrapTitle ? styles.wrapTitle : "",
            local.href !== undefined ? styles.link : "",
            local.class,
        );

    const style = () =>
        mergeStyle(
            {
                "--list-indent-level": local.level ?? contextLevel,
                ...listCtx?.getItemStyle(local.value),
            },
            local.style,
        );

    let radio: HTMLInputElement | undefined;

    const handlePointerDown = (e: PointerEvent) => {
        if (listCtx?.isReorderable() && !local.fixed) {
            listCtx.handlePointerDown(local.value, e);
        }
    };

    // a list of buttons: the arrows move between items, and Enter or Space
    // presses one. Another list's arrows are its native radio group's.
    const moveFocus = (e: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
        if (!isButtons() || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        const step =
            e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
        const list = listCtx?.containerRef();
        if (!step || !list) return;
        e.preventDefault();
        const items = [...list.querySelectorAll<HTMLInputElement>(`.${styles.PaperListItem} > input:enabled`)];
        items[(items.indexOf(e.currentTarget) + step + items.length) % items.length]?.focus();
    };

    const handleCloseClick = async (e: MouseEvent) => {
        e.stopPropagation();
        e.preventDefault();

        let isPrevented = false;
        const closeEvent: PaperListItemCloseEvent = {
            value: local.value,
            nativeEvent: e,
            preventDefault: () => {
                isPrevented = true;
            },
            get defaultPrevented() {
                return isPrevented;
            },
        };

        if (local.onBeforeClose) {
            const res = await local.onBeforeClose(closeEvent);
            if (res === false) {
                isPrevented = true;
            }
        }

        if (!isPrevented && listCtx?.onBeforeItemClose) {
            const res = await listCtx.onBeforeItemClose(closeEvent);
            if (res === false) {
                isPrevented = true;
            }
        }

        local.onClose?.(closeEvent);
        listCtx?.onItemClose?.(closeEvent);

        if (!closeEvent.defaultPrevented) {
            local.onClosed?.(local.value);
            listCtx?.onItemClosed?.(local.value);
        }
    };

    const content = () => (
        <>
            <ItemIcon icon={icon()} loaderStatus={local.loaderStatus} percent={local.percent} />

            <div class={styles.itemText}>
                <PaperText class={styles.listTitle} size={2} weight={listCtx?.isMenu() ? 500 : 600}>
                    <span ref={titleRef}>{local.children}</span>
                    <Show when={isCloseable()}>
                        <PaperButton size="tiny"
                            class={styles.closeButton}
                            icon
                            aria-label={t("common.close")}
                            onPointerDown={(e) => {
                                e.stopPropagation();
                                e.preventDefault();
                            }}
                            onClick={handleCloseClick}>
                            close
                        </PaperButton>
                    </Show>
                </PaperText>
                <Show when={description()}>
                    <PaperText
                        class={styles.listDescription}
                        size={1}
                        weight={500}
                    >
                        {description()}
                    </PaperText>
                </Show>
            </div>

            <Show when={actions()}>
                <span class={styles.itemActions} onPointerDown={stopPress} onClick={keepClick}>
                    {actions()}
                </span>
            </Show>
        </>
    );

    const drags = {
        onDragOver: (e: DragEvent) => local.onDragOver?.(e),
        onDragLeave: (e: DragEvent) => local.onDragLeave?.(e),
        onDrop: (e: DragEvent) => local.onDrop?.(e),
    };

    return (
        <Show
            when={local.href === undefined}
            fallback={
                <a
                    data-value={String(local.value)}
                    data-fixed={local.fixed ? "" : undefined}
                    {...(rest as JSX.AnchorHTMLAttributes<HTMLAnchorElement>)}
                    href={local.disabled ? undefined : local.href}
                    aria-disabled={local.disabled ? "true" : undefined}
                    aria-current={isSelected() ? "page" : undefined}
                    class={className()}
                    classList={local.classList}
                    style={style()}
                    onPointerDown={handlePointerDown}
                    onClick={(e) => {
                        if (local.disabled) return;
                        // the props are typed for a label; on a link item the
                        // handler's currentTarget is the link
                        callEventHandler(
                            local.onClick as unknown as JSX.EventHandlerUnion<HTMLAnchorElement, MouseEvent>,
                            e,
                        );
                        openPage();
                    }}
                    {...drags}
                >
                    {content()}
                </a>
            }
        >
            <Dynamic
                component={selectable() ? "label" : "div"}
                data-value={String(local.value)}
                data-fixed={local.fixed ? "" : undefined}
                {...rest}
                class={className()}
                classList={local.classList}
                style={style()}
                onPointerDown={handlePointerDown}
                onClick={(e: MouseEvent & { currentTarget: HTMLLabelElement; target: Element }) => {
                    // a click on the label is sent on to its radio as a second
                    // click, and a key press sends only that one: answer it alone
                    if (selectable() && e.target !== radio) return;
                    callEventHandler(local.onClick, e);
                    openPage();
                }}
                {...drags}
            >
                <Show when={selectable()}>
                    <SelectionRadioInput
                        ref={(el) => (radio = el)}
                        value={local.value}
                        disabled={local.disabled}
                        button={isButtons()}
                        onKeyDown={moveFocus}
                    />
                </Show>
                {content()}
            </Dynamic>
        </Show>
    );
}

export interface PaperListActionProps extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
    icon?: JSX.Element | string;
    level?: number;
}

/**
 * An item that does something (opens a dialog, starts a new item) instead
 * of being chosen: it looks like the list's items, but is never the list's
 * value, and never opens a page in a phone-width panel.
 */
export function PaperListAction(props: ParentProps<PaperListActionProps>) {
    const [local, rest] = splitProps(props, ["icon", "level", "disabled", "class", "style", "children"]);
    const listCtx = usePaperListContext();
    const contextLevel = useContext(ListLevelContext);
    const icon = children(() => local.icon);
    return (
        <button
            {...rest}
            type="button"
            disabled={local.disabled}
            class={cx(styles.PaperListItem, styles.action, local.disabled ? styles.disabled : "", local.class)}
            style={levelStyle(local.level ?? contextLevel, local.style)}
        >
            <ItemIcon icon={icon()} />
            <div class={styles.itemText}>
                <PaperText
                    class={styles.listTitle}
                    size={2}
                    weight={listCtx?.isMenu() ? 500 : 600}
                >
                    <span>{local.children}</span>
                </PaperText>
            </div>
        </button>
    );
}
