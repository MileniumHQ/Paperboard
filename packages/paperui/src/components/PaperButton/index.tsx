import styles from "./index.module.css";
import { children, createEffect, createSignal, on, onCleanup, Show, splitProps, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { roleVars, isPaperRole } from "../../utils/colors";
import { PaperIcon } from "../PaperIcon";
import { PaperLoader } from "../PaperLoader";
import { haptic } from "../../utils/haptics";
import hidden from "../shared/visuallyHidden.module.css";
import type { PaperButtonVariant } from "../../types";
import { mergeStyle } from "../../utils/style";
import { cx } from "../../utils/cx";
import { t } from "../../lang";
import { usePaperButtonGroup } from "../PaperButtonGroup/context";

export type PaperButtonSize = "tiny" | "small" | "medium" | "large";

export interface PaperButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
    icon?: boolean;
    /** medium is the default; large is the hero CTA, tiny a low-emphasis control. In a PaperButtonGroup, the group's size. */
    size?: PaperButtonSize;
    variant?: PaperButtonVariant;
    /** stretches across its container, like PaperInput's fullWidth */
    fullWidth?: boolean;
    ref?: HTMLButtonElement | ((el: HTMLButtonElement) => void);
    /** When set, renders an anchor styled as a button instead of a button. */
    href?: string;
    target?: JSX.AnchorHTMLAttributes<HTMLAnchorElement>["target"];
    rel?: string;
    /**
     * Its own action is running: a loader takes the place of its icon and it
     * can't be pressed. The loader stays at least a moment, so a quick
     * action never flashes it.
     */
    busy?: boolean;
    /**
     * Its action went through. Turning true, after any loader, the button
     * turns green with a check for a moment, then goes back on its own.
     * createAction's `done` is this.
     */
    done?: boolean;
    /** what a screen reader hears when `done` shows, such as "Saved" (default "Done", in the person's language) */
    doneLabel?: string;
}

/** the shortest a busy button's loader shows */
const BUSY_AT_LEAST = 600;
/** how long a done button stays green */
const DONE_FOR = 1500;

export function PaperButton(props: PaperButtonProps) {
    const [local, rest] = splitProps(props, [
        "icon",
        "size",
        "variant",
        "fullWidth",
        "disabled",
        "class",
        "classList",
        "children",
        "type",
        "ref",
        "style",
        "href",
        "target",
        "rel",
        "onClick",
        "busy",
        "done",
        "doneLabel",
    ]);

    // busy holds its loader a moment past the end of the work, and a done
    // that arrives meanwhile waits for it, so the check follows the loader
    const [spinning, setSpinning] = createSignal(false);
    const [flashing, setFlashing] = createSignal(false);
    let spinStart = 0;
    let doneWaiting = false;
    let spinTimer: ReturnType<typeof setTimeout> | undefined;
    let flashTimer: ReturnType<typeof setTimeout> | undefined;
    onCleanup(() => {
        clearTimeout(spinTimer);
        clearTimeout(flashTimer);
    });
    const flash = () => {
        doneWaiting = false;
        haptic("success");
        setFlashing(true);
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => setFlashing(false), DONE_FOR);
    };
    createEffect(
        on(
            () => Boolean(local.busy),
            (busy) => {
                clearTimeout(spinTimer);
                if (busy) {
                    doneWaiting = false;
                    clearTimeout(flashTimer);
                    setFlashing(false);
                    spinStart = Date.now();
                    setSpinning(true);
                    return;
                }
                const stop = () => {
                    setSpinning(false);
                    if (doneWaiting) flash();
                };
                const left = BUSY_AT_LEAST - (Date.now() - spinStart);
                if (left > 0) spinTimer = setTimeout(stop, left);
                else stop();
            },
        ),
    );
    createEffect(
        on(
            () => Boolean(local.done),
            (done) => {
                if (!done) {
                    doneWaiting = false;
                    return;
                }
                if (spinning()) doneWaiting = true;
                else flash();
            },
            { defer: true },
        ),
    );
    // what stands in for the icon: the loader while busy, then the check
    const marked = () => spinning() || flashing();
    // in its own span: a marked button hides the PaperIcons that are its direct children
    const mark = () => (
        <span class={styles.mark}>
            <Show when={spinning()} fallback={<PaperIcon>check</PaperIcon>}>
                <PaperLoader size="small" loaderStatus="indeterminate" />
            </Show>
        </span>
    );
    // busy can't be pressed, or followed as a link
    const disabled = () => Boolean(local.disabled) || spinning();

    // in a group, it is one of the group's segments, at the group's size
    const group = usePaperButtonGroup();
    const size = () => (group ? group.size() : (local.size ?? "medium"));
    const [element, setElement] = createSignal<HTMLButtonElement>();
    if (group) {
        createEffect(
            on([element, () => String(props["aria-pressed"]) === "true"], ([own, pressed]) => {
                if (own) group.hold(own, pressed);
            }),
        );
        onCleanup(() => {
            const own = element();
            if (own) group.hold(own, false);
        });
    }

    const content = children(() => local.children);
    // an icon button given its glyph's name as text
    const glyph = () => {
        const c = content();
        return local.icon && typeof c === "string" ? c : null;
    };

    // a disabled anchor drops its href: without one it is not a link, so it
    // cannot be followed, focused, or clicked into its handler
    const inertLink = () => Boolean(local.href) && disabled();

    const className = () =>
        cx(
            styles.PaperButton,
            styles[`size-${size()}`],
            group ? styles.grouped : "",
            local.variant === "text" ? styles.text : "",
            local.variant === "outline" ? styles.outline : "",
            disabled() ? styles.disabled : "",
            marked() ? styles.marked : "",
            flashing() ? styles.done : "",
            local.icon ? styles.icon : "",
            local.fullWidth ? styles.fullWidth : "",
            local.class,
        );

    const roleStyle = () =>
        flashing()
            ? roleVars("success")
            : local.variant && isPaperRole(local.variant)
              ? roleVars(local.variant)
              : {};

    // an icon button's glyph is ligature text, never its name: the name is
    // aria-label, or the title the button already shows on hover
    const ariaLabel = () => props["aria-label"] ?? (local.icon ? props.title : undefined);

    return (
        <Dynamic
            component={local.href ? "a" : "button"}
            type={local.href ? undefined : (local.type ?? "button")}
            href={inertLink() ? undefined : local.href}
            target={local.target}
            rel={local.rel}
            {...rest}
            ref={(own: HTMLButtonElement) => {
                setElement(own);
                if (typeof local.ref === "function") local.ref(own);
            }}
            class={className()}
            classList={local.classList}
            style={mergeStyle(roleStyle(), local.style)}
            disabled={local.href ? undefined : disabled()}
            aria-busy={spinning() || undefined}
            aria-disabled={inertLink() ? "true" : undefined}
            onClick={inertLink() ? undefined : local.onClick}
            aria-label={ariaLabel()}
        >
            <Show when={glyph()} fallback={
                <>
                    <Show when={marked()}>{mark()}</Show>
                    {content()}
                </>
            }>
                {(name) => (
                    <Show when={marked()} fallback={<PaperIcon>{name()}</PaperIcon>}>
                        {mark()}
                    </Show>
                )}
            </Show>
            <span class={hidden.liveRegion} aria-live="polite">
                {flashing() ? (local.doneLabel ?? t("button.done")) : ""}
            </span>
        </Dynamic>
    );
}
