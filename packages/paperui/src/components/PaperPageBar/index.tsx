import { children, Show, type JSX } from "solid-js";
import { PaperBreadcrumbs } from "../PaperBreadcrumbs";
import { PaperButton } from "../PaperButton";
import { PaperIcon } from "../PaperIcon";
import { cx } from "../../utils/cx";
import styles from "./index.module.css";
import { t } from "../../lang";

export interface PaperPageBarProps {
    title: JSX.Element;
    /** where the person is inside the page, after its title, outermost first; the last one is kept whole */
    crumbs?: readonly string[];
    /** makes the trail's earlier places buttons back to them (see PaperBreadcrumbs) */
    onSelectCrumb?: (index: number) => void;
    /** which of them; default every one but the last */
    canSelectCrumb?: (index: number) => boolean;
    /** a Material icon name, or an element (an app's own icon) */
    icon?: JSX.Element;
    /** the Back button; without it there is none */
    onBack?: () => void;
    /** smaller text and buttons: a dialog's header, a window's title bar */
    dense?: boolean;
    /** a shorter bar with a smaller title: an app's top-level page */
    slim?: boolean;
    /** controls at the bar's end */
    children?: JSX.Element;
    /** for aria-labelledby: the id of the title's element */
    titleId?: string;
    class?: string;
    style?: JSX.CSSProperties;
    onPointerDown?: (e: PointerEvent) => void;
    /** true: a swipe that starts on the bar is not the page's own swipe back */
    noSwipeBack?: boolean;
}

/** The bar over an opened page or dialog: Back, its icon, and "Title › Crumb › Crumb". */
export function PaperPageBar(props: PaperPageBarProps) {
    const icon = children(() => props.icon);
    return (
        <header
            class={cx(styles.bar, props.slim ? styles.slim : "", props.dense ? styles.dense : "", props.onBack ? "" : styles.plain, props.class)}
            style={props.style}
            onPointerDown={(e) => props.onPointerDown?.(e)}
            data-paper-no-swipe-back={props.noSwipeBack ? "" : undefined}
        >
            <Show when={props.onBack}>
                {(onBack) => (
                    <PaperButton icon variant="text" size={props.dense ? "tiny" : undefined} aria-label={t("common.back")} onClick={() => onBack()()}>
                        <PaperIcon>arrow_back</PaperIcon>
                    </PaperButton>
                )}
            </Show>
            <Show when={icon()}>
                <span class={styles.icon} aria-hidden="true">
                    {typeof icon() === "string" ? <PaperIcon>{icon()}</PaperIcon> : icon()}
                </span>
            </Show>
            <PaperBreadcrumbs
                title={props.title}
                titleId={props.titleId}
                crumbs={props.crumbs}
                onSelect={props.onSelectCrumb}
                canSelect={props.canSelectCrumb}
                size={props.dense || props.slim ? "medium" : "large"}
            />
            {props.children}
        </header>
    );
}
