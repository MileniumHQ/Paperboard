import styles from "./index.module.css";
import { children, splitProps, createUniqueId, Show, type JSX, type ParentProps } from "solid-js";
import { ModalLayer } from "./layer";
import { PaperPageBar } from "../PaperPageBar";
import { PaperIcon } from "../PaperIcon";
import { PaperButton } from "../PaperButton";
import { cx } from "../../utils/cx";

export interface PaperModalProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "title"> {
    open?: boolean;
    onClose?: () => void;
    title?: JSX.Element | string;
    /** where the person is inside the dialog, after its title, outermost first */
    crumbs?: readonly string[];
    /** makes the trail's earlier places buttons back to them (see PaperBreadcrumbs) */
    onSelectCrumb?: (index: number) => void;
    /** before the title: a Material icon name, or an element */
    icon?: JSX.Element;
    /** a Back button before the title, and where the system's Back goes; Escape still closes */
    onBack?: () => void;
    size?: "small" | "medium" | "large" | "full";
    fullscreen?: boolean;
    closeOnBackdropClick?: boolean;
    closeOnEsc?: boolean;
    noHeader?: boolean;
    noPadding?: boolean;
    footer?: JSX.Element;
    /** "bottom" rises from the screen's bottom edge, like a phone's sheet */
    placement?: "center" | "bottom";
    /**
     * Stays open and mounted but isn't shown and takes no input: what was
     * picked up from it is being carried elsewhere, and the touch that
     * picked it up must keep its element.
     */
    concealed?: boolean;
}

export function PaperModal(props: ParentProps<PaperModalProps>) {
    const titleId = `paper-modal-title-${createUniqueId()}`;
    const [local, rest] = splitProps(props, [
        "open",
        "onClose",
        "title",
        "crumbs",
        "onSelectCrumb",
        "icon",
        "onBack",
        "size",
        "fullscreen",
        "closeOnBackdropClick",
        "closeOnEsc",
        "noHeader",
        "noPadding",
        "footer",
        "placement",
        "concealed",
        "class",
        "classList",
        "children",
    ]);
    // resolved once, and kept across openings: the dialog's name is read from it too
    const title = children(() => local.title);

    const sizeClass = () => {
        if (local.fullscreen) return styles.fullscreen;
        switch (local.size) {
            case "small":
                return styles.small;
            case "large":
                return styles.large;
            case "full":
                return styles.full;
            case "medium":
            default:
                return styles.medium;
        }
    };

    return (
        <ModalLayer
            open={local.open}
            onClose={local.onClose}
            onBack={local.onBack}
            closeOnBackdropClick={local.closeOnBackdropClick}
            closeOnEsc={local.closeOnEsc}
            placement={local.placement}
            concealed={local.concealed}
            aria-labelledby={title() && !local.noHeader ? titleId : undefined}
            {...rest}
            class={cx(styles.modalBox, sizeClass(), local.class)}
            classList={local.classList}
            content={() => {
                const footer = children(() => local.footer);
                return (
                                <>
                                <Show
                                    when={
                                        !local.noHeader &&
                                        (title() || local.onClose || local.onBack)
                                    }
                                >
                                    <PaperPageBar
                                        slim
                                        class={styles.header}
                                        title={title()}
                                        titleId={titleId}
                                        crumbs={local.crumbs}
                                        onSelectCrumb={local.onSelectCrumb}
                                        icon={local.icon}
                                        onBack={local.onBack}
                                    >
                                        <Show when={local.onClose}>
                                            <PaperButton icon type="button" variant="text" onClick={() => local.onClose?.()} aria-label="Close modal">
                                                <PaperIcon aria-hidden="true">close</PaperIcon>
                                            </PaperButton>
                                        </Show>
                                    </PaperPageBar>
                                </Show>

                                <Show when={local.noHeader && local.onClose}>
                                    <PaperButton size="tiny"
                                        icon
                                        type="button"
                                        variant="text"
                                        onClick={() => local.onClose?.()}
                                        aria-label="Close modal"
                                        class={styles.floatingCloseBtn}>
                                        <PaperIcon aria-hidden="true" zeroHeight>
                                            close
                                        </PaperIcon>
                                    </PaperButton>
                                </Show>

                                <div
                                    class={cx(
                                        styles.body,
                                        local.noPadding ? styles.noPadding : "",
                                    )}
                                >
                                    {local.children}
                                </div>

                                <Show when={footer()}>
                                    <div class={styles.footer}>{footer()}</div>
                                </Show>
                                </>
                );
            }}
        />
    );
}
