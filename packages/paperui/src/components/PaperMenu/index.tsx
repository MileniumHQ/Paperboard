import styles from "./index.module.css";
import {
    children,
    createContext,
    useContext,
    createEffect,
    on,
    createSignal,
    splitProps,
    onCleanup,
    Show,
    type ParentProps,
    type JSX,
} from "solid-js";
import { usePaperPanel } from "../../contexts/panel";
import { PaperIcon } from "../PaperIcon";
import { PaperText, type PaperTextProps } from "../PaperText";
import {
    SelectionProvider,
    SelectionRadioInput,
    useSelectionItem,
    type SingleSelectionProviderProps,
} from "../contexts/selection";
import { callEventHandler } from "../../utils/events";

import type { PaperSpacing } from "../../types";
import { resolveSpacing } from "../../utils/theme";
import { mergeStyle } from "../../utils/style";
import { cx } from "../../utils/cx";

const MenuLevelContext = createContext<number>(0);
// true for a PaperPanel's navigation menu: its entries open the panel's
// interface page in the phone layout
const PanelNavContext = createContext<() => boolean>(() => false);

export function useMenuLevel() {
    return useContext(MenuLevelContext) ?? 0;
}

export type PaperMenuSpacing = boolean | PaperSpacing;

export type PaperMenuProps = SingleSelectionProviderProps &
    JSX.HTMLAttributes<HTMLDivElement> & {
        direction?: "horizontal" | "vertical";
        horizontal?: boolean;
        spacing?: PaperMenuSpacing;
        /** Drops the trailing divider and surface so the menu can sit inside a
         *  host sidebar that already provides its own frame. */
        embedded?: boolean;
    };

export function PaperMenu(props: ParentProps<PaperMenuProps>) {
    let menuRef: HTMLDivElement | undefined;
    const [local, rest] = splitProps(props, [
        "name",
        "value",
        "defaultValue",
        "onValueChange",
        "direction",
        "horizontal",
        "spacing",
        "embedded",
        "class",
        "classList",
        "style",
        "children",
    ]);

    const isHorizontal = () => local.direction === "horizontal" || Boolean(local.horizontal);
    const panel = usePaperPanel();
    // a sidebar directly in a PaperPanel; a tab strip or an embedded menu
    // is some other surface's navigation
    const isPanelNav = () => Boolean(panel?.inPanel) && !isHorizontal() && !local.embedded;
    const isCompact = () => isPanelNav() && Boolean(panel?.compact?.());

    const resolvedSpacing = () => {
        if (local.spacing === undefined) return undefined; // the stylesheet's default gap
        if (local.spacing === false) return "0px";
        if (local.spacing === true) return resolveSpacing("onefourth");
        return resolveSpacing(local.spacing);
    };

    const className = () =>
        cx(
            styles.PaperMenu,
            isHorizontal() ? styles.horizontal : "",
            local.spacing ? styles.spacing : "",
            local.embedded ? styles.embedded : "",
            isCompact() ? styles.compact : "",
            local.class,
        );

    const style = () => {
        const gapVal = resolvedSpacing();
        return mergeStyle(gapVal ? { "--menu-spacing": gapVal } : {}, local.style);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
        if (!menuRef) return;
        const focusables = Array.from(
            menuRef.querySelectorAll<HTMLElement>(
                `.${styles.PaperMenuItem}:not(.${styles.disabled}), .${styles.sectionHeader}[tabindex="0"]`
            )
        );
        if (focusables.length === 0) return;

        const currentIndex = focusables.indexOf(document.activeElement as HTMLElement);

        if (e.key === "ArrowDown" || e.key === "ArrowRight") {
            e.preventDefault();
            const nextIndex = currentIndex < focusables.length - 1 ? currentIndex + 1 : 0;
            focusables[nextIndex]?.focus();
        } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
            e.preventDefault();
            const prevIndex = currentIndex > 0 ? currentIndex - 1 : focusables.length - 1;
            focusables[prevIndex]?.focus();
        } else if (e.key === "Home") {
            e.preventDefault();
            focusables[0]?.focus();
        } else if (e.key === "End") {
            e.preventDefault();
            focusables[focusables.length - 1]?.focus();
        }
    };

    return (
        <SelectionProvider
            name={local.name}
            value={local.value}
            defaultValue={local.defaultValue}
            onValueChange={local.onValueChange}
        >
            <MenuLevelContext.Provider value={0}>
                <PanelNavContext.Provider value={isPanelNav}>
                    <div
                        ref={menuRef}
                        {...rest}
                        class={className()}
                        classList={local.classList}
                        style={style()}
                        inert={isCompact() && Boolean(panel?.pageOpen?.())}
                        onKeyDown={handleKeyDown}
                    >
                        {local.children}
                    </div>
                </PanelNavContext.Provider>
            </MenuLevelContext.Provider>
        </SelectionProvider>
    );
}

export interface PaperMenuSectionProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "title"> {
    title: string | JSX.Element;
    icon?: JSX.Element | string;
    defaultOpen?: boolean;
    /** controlled: whether it's open. Pair it with onOpenChange */
    open?: boolean;
    /** a press on the header asks for the other state */
    onOpenChange?: (open: boolean) => void;
    collapsible?: boolean;
}

export function PaperMenuSection(props: ParentProps<PaperMenuSectionProps>) {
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

    const currentLevel = useMenuLevel();
    const nextLevel = currentLevel + 1;

    const style = () => mergeStyle(
        {
            "--menu-indent-level": currentLevel,
        },
        local.style,
    );

    return (
        <div
            {...rest}
            class={cx(styles.PaperMenuSection, local.class)}
            classList={local.classList}
            style={style()}
        >
            <div
                class={styles.sectionHeader}
                onClick={toggleOpen}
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
                            <PaperIcon class={styles.menuIcon} zeroHeight>
                                {icon()}
                            </PaperIcon>
                        ) : (
                            <span class={styles.menuIcon}>{icon()}</span>
                        )}
                    </Show>
                    {typeof title() === "string" ? (
                        <PaperText size={2} weight={700}>
                            {title()}
                        </PaperText>
                    ) : (
                        title()
                    )}
                </div>

                <Show when={isCollapsible()}>
                    <PaperIcon
                        class={cx(
                            styles.sectionChevron,
                            styles.menuIcon,
                            isOpen() ? styles.open : "",
                        )}
                        zeroHeight
                    >
                        chevron_right
                    </PaperIcon>
                </Show>
            </div>

            <Show when={isOpen()}>
                <MenuLevelContext.Provider value={nextLevel}>
                    <div class={styles.sectionContent}>{local.children}</div>
                </MenuLevelContext.Provider>
            </Show>
        </div>
    );
}

export type PaperMenuLabelProps = PaperTextProps;

/** A group label between menu entries: names the entries that follow it. */
export function PaperMenuLabel(props: ParentProps<PaperMenuLabelProps>) {
    const [local, rest] = splitProps(props, ["class", "style", "children"]);
    const level = useMenuLevel();
    return (
        <PaperText
            as="div"
            {...rest}
            preset="section"
            class={cx(styles.menuLabel, local.class)}
            style={mergeStyle(
                {
                    "--menu-indent-level": level,
                },
                local.style,
            )}
        >
            {local.children}
        </PaperText>
    );
}

export interface PaperMenuItemProps
    extends Omit<JSX.InputHTMLAttributes<HTMLInputElement>, "onContextMenu" | "onDragOver" | "onDragLeave" | "onDrop"> {
    value: string | number;
    description?: JSX.Element | string;
    icon?: JSX.Element | string;
    disabled?: boolean;
    level?: number;
    /** Renders the entry as a link to this URL instead of a radio choice.
        The menu's `value` still marks the matching entry as the current
        page (`aria-current="page"`). */
    href?: string;
    /** A right-click or long press on the entry (its label, or its link), not on the hidden input. */
    onContextMenu?: JSX.EventHandler<HTMLElement, MouseEvent>;
    /** What is dragged over the entry, such as createPaperFileViewDropTarget's handlers. */
    onDragOver?: (event: DragEvent) => void;
    onDragLeave?: (event: DragEvent) => void;
    onDrop?: (event: DragEvent) => void;
}

export function PaperMenuItem(props: ParentProps<PaperMenuItemProps>) {
    const [local, rest] = splitProps(props, [
        "value",
        "description",
        "icon",
        "disabled",
        "level",
        "class",
        "classList",
        "children",
        "style",
        "href",
        "onClick",
        "onContextMenu",
        "onDragOver",
        "onDragLeave",
        "onDrop",
    ]);

    const { isSelected, select } = useSelectionItem(
        () => local.value,
        () => local.disabled,
    );
    const contextLevel = useMenuLevel();
    const panel = usePaperPanel();
    const isPanelNav = useContext(PanelNavContext);
    let textRef: HTMLDivElement | undefined;
    const icon = children(() => local.icon);
    const description = children(() => local.description);

    // the phone layout's page bar names the open entry with its title and icon
    // (after render: the title is read from the rendered label)
    createEffect(on([isPanelNav, () => local.value], ([panelNav, value]) => {
        const register = panel?.registerEntry;
        if (!panelNav || !register) return;
        const unregister = register(value, {
            // the title is the text block's first element; the description follows
            title: () => textRef?.firstElementChild?.textContent?.trim() || String(local.value),
            get icon() {
                const glyph = icon();
                return typeof glyph === "string" ? glyph : undefined;
            },
        });
        onCleanup(unregister);
    }));

    // tapping an entry opens its page, even the entry already selected
    const activate = () => {
        if (local.disabled || !isPanelNav() || !panel?.compact?.()) return;
        panel.openPage?.();
    };
    const effectiveLevel = () => local.level ?? contextLevel;

    const className = () =>
        cx(
            styles.PaperMenuItem,
            // a phone-width panel's menu is a list of buttons: what an entry
            // opens covers the menu, so none stays highlighted
            isSelected() && !(isPanelNav() && panel?.compact?.()) ? styles.selected : "",
            local.disabled ? styles.disabled : "",
            local.class,
        );

    const style = () => mergeStyle(
        {
            "--menu-indent-level": effectiveLevel(),
        },
        local.style,
    );

    const drags = {
        onDragOver: (e: DragEvent) => local.onDragOver?.(e),
        onDragLeave: (e: DragEvent) => local.onDragLeave?.(e),
        onDrop: (e: DragEvent) => local.onDrop?.(e),
    };

    const content = () => (
        <>
            <Show when={icon()}>
                {typeof icon() === "string" ? (
                    <PaperIcon class={styles.menuIcon} zeroHeight>
                        {icon()}
                    </PaperIcon>
                ) : (
                    <span class={styles.menuIcon}>{icon()}</span>
                )}
            </Show>

            <div ref={textRef} class={styles.itemText}>
                <PaperText class={styles.menuTitle} size={2} weight={500}>
                    {local.children}
                </PaperText>
                <Show when={description()}>
                    <PaperText class={styles.menuDescription} size={1} weight={600}>
                        {description()}
                    </PaperText>
                </Show>
            </div>
        </>
    );

    return (
        <Show
            when={local.href === undefined}
            fallback={
                <a
                    {...(rest as JSX.AnchorHTMLAttributes<HTMLAnchorElement>)}
                    href={local.disabled ? undefined : local.href}
                    aria-disabled={local.disabled ? "true" : undefined}
                    aria-current={isSelected() ? "page" : undefined}
                    class={[className(), styles.link].join(" ")}
                    classList={local.classList}
                    style={style()}
                    onClick={(e) => {
                        if (local.disabled) return;
                        // the props are typed for the radio choice; on a
                        // link entry the handler's currentTarget is the link
                        callEventHandler(
                            local.onClick as unknown as JSX.EventHandlerUnion<HTMLAnchorElement, MouseEvent>,
                            e,
                        );
                        activate();
                    }}
                    onContextMenu={(e) => local.onContextMenu?.(e)}
                    {...drags}
                >
                    {content()}
                </a>
            }
        >
            <label
                tabIndex={local.disabled ? -1 : 0}
                class={className()}
                classList={local.classList}
                style={style()}
                onClick={activate}
                onContextMenu={(e) => local.onContextMenu?.(e)}
                {...drags}
                onKeyDown={(e) => {
                    if (!local.disabled && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        select();
                        activate();
                    }
                }}
            >
                <SelectionRadioInput
                    {...rest}
                    onClick={local.onClick}
                    value={local.value}
                    disabled={local.disabled}
                />
                {content()}
            </label>
        </Show>
    );
}

export interface PaperMenuActionProps extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
    icon?: JSX.Element | string;
    level?: number;
}

/**
 * An entry that does something (opens a dialog, starts a new item) instead
 * of being chosen: it looks like the menu's entries, but is never the
 * menu's value, and never opens a page in a phone-width panel.
 */
export function PaperMenuAction(props: ParentProps<PaperMenuActionProps>) {
    const [local, rest] = splitProps(props, ["icon", "level", "disabled", "class", "style", "children"]);
    const contextLevel = useMenuLevel();
    return (
        <button
            {...rest}
            type="button"
            disabled={local.disabled}
            class={cx(styles.PaperMenuItem, styles.action, local.disabled ? styles.disabled : "", local.class)}
            style={mergeStyle({ "--menu-indent-level": local.level ?? contextLevel }, local.style)}
        >
            <Show when={local.icon}>
                {(glyph) =>
                    typeof glyph() === "string" ? (
                        <PaperIcon class={styles.menuIcon} zeroHeight>
                            {glyph()}
                        </PaperIcon>
                    ) : (
                        <span class={styles.menuIcon}>{glyph()}</span>
                    )
                }
            </Show>
            <div class={styles.itemText}>
                <PaperText class={styles.menuTitle} size={2} weight={500}>
                    {local.children}
                </PaperText>
            </div>
        </button>
    );
}
