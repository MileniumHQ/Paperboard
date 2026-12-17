import styles from "./index.module.css";
import { splitProps, type JSX } from "solid-js";
import { roleVars, isPaperRole } from "../../utils/colors";
import { haptic } from "../../utils/haptics";
import { pressedOutside } from "../../utils/pressCancel";
import type { PaperRole } from "../../types";
import { mergeStyle } from "../../utils/style";
import { cx } from "../../utils/cx";

export interface PaperEffectProps extends JSX.HTMLAttributes<HTMLDivElement> {
    colorless?: boolean;
    variant?: PaperRole;
    disabled?: boolean;
    /** fills its row or grid cell, and the control it lifts fills it too */
    fullWidth?: boolean;
    /** a surface that isn't pressed, like a card: its depth, without the hover and press */
    still?: boolean;
}

export function PaperEffect(props: PaperEffectProps) {
    const [local, rest] = splitProps(props, [
        "colorless",
        "variant",
        "disabled",
        "fullWidth",
        "still",
        "class",
        "classList",
        "children",
        "style",
    ]);

    const isColorless = () => local.colorless || local.disabled;

    const roleStyle = () =>
        local.variant && isPaperRole(local.variant)
            ? roleVars(local.variant)
            : {};

    const className = () =>
        cx(
            styles.PaperEffect,
            isColorless() ? styles.colorless : "",
            local.disabled ? styles.disabled : "",
            local.fullWidth ? styles.fullWidth : "",
            local.still ? styles.still : "",
            local.class,
        );

    // a finger lifted where it pressed feels the paper go down and spring
    // back; a press that became a scroll, or slid off, is cancelled and
    // feels nothing
    let pressed: number | null = null;
    const onPress = (e: PointerEvent) => {
        pressed = e.pointerType === "touch" && !local.still ? e.pointerId : null;
    };
    const onRelease = (e: PointerEvent) => {
        if (pressed !== e.pointerId) return;
        pressed = null;
        const el = e.currentTarget as HTMLElement;
        if (pressedOutside(el, e.clientX, e.clientY)) return;
        // dressed as disabled (see the stylesheet): no press to feel
        if (local.disabled || el.querySelector(":disabled, [class*='disabled']")) return;
        haptic(local.variant === "danger" ? "thud" : "paper");
    };
    const onCancel = () => {
        pressed = null;
    };

    return (
        <div
            {...rest}
            class={className()}
            classList={local.classList}
            style={mergeStyle(roleStyle(), local.style)}
            on:pointerdown={onPress}
            on:pointerup={onRelease}
            on:pointercancel={onCancel}
        >
            {local.children}
        </div>
    );
}
