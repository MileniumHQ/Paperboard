import styles from "./index.module.css";
import { splitProps, Show, type ParentProps, type JSX } from "solid-js";
import { PaperIcon } from "../PaperIcon";
import { cx } from "../../utils/cx";

export interface PaperLinkProps extends JSX.AnchorHTMLAttributes<HTMLAnchorElement> {
    external?: boolean;
    /** The open-in-new icon after an external link's text; `false` keeps a new-tab link unmarked, such as in a site's top bar. */
    marker?: boolean;
}

export function PaperLink(props: ParentProps<PaperLinkProps>) {
    const [local, rest] = splitProps(props, ["external", "marker", "class", "classList", "children", "target", "rel"]);

    const isExternal = () => local.external ?? Boolean(rest.href?.startsWith("http"));

    return (
        <a
            {...rest}
            target={local.target ?? (isExternal() ? "_blank" : undefined)}
            rel={local.rel ?? (isExternal() ? "noopener noreferrer" : undefined)}
            class={cx(styles.PaperLink, local.class)}
            classList={local.classList}
        >
            {local.children}
            <Show when={isExternal() && local.marker !== false}>
                <PaperIcon class={styles.externalIcon} zeroHeight>
                    open_in_new
                </PaperIcon>
            </Show>
        </a>
    );
}
