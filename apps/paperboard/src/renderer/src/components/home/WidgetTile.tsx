import { PaperButton, PaperWidget, PaperWidgetMessage } from "@mileniumhq/paperui";
import { type Component, type JSX, Show } from "solid-js";
import styles from "./Home.module.css";
import { t } from "../../../../shared/lang";

export type TileStatus =
    | { kind: "ok" }
    | { kind: "waiting"; message: string }
    | { kind: "unavailable"; message: string; retry?: () => void };

// A placed widget's card: its content (a panel's frame or a built-in
// widget), what it shows when it can't, and the edit-mode controls.
export interface WidgetTileProps {
    instanceId: string;
    status: TileStatus;
    /** the content may exist: in view recently and Home not suspended */
    live: boolean;
    editing: boolean;
    selected: boolean;
    lifted: boolean;
    style: JSX.CSSProperties;
    label: string;
    sizeLabel: string;
    /** one cell wide: no room for buttons under a message */
    oneCell: boolean;
    children: JSX.Element;
    ref: (el: HTMLDivElement) => void;
    onRemove: () => void;
    onPointerDown: (event: PointerEvent) => void;
    onKeyDown: (event: KeyboardEvent) => void;
    onFocus: () => void;
}

const WidgetTile: Component<WidgetTileProps> = (props) => {
    const status = () => props.status;
    const retry = () => {
        const current = status();
        return current.kind === "unavailable" ? current.retry : undefined;
    };
    return (
        <div
            ref={props.ref}
            class={styles.tile}
            classList={{ [styles.lifted]: props.lifted, [styles.selected]: props.selected && props.editing }}
            style={props.style}
            data-home-item={props.instanceId}
            data-home-status={status().kind}
        >
            <div class={styles.card}>
                <Show
                    when={status().kind === "ok"}
                    fallback={
                        // laid out and fitted like the widget it stands in for:
                        // its name, then why it isn't there. A one-cell tile
                        // has no room for buttons: its Retry is the whole tile,
                        // and it is removed while Home is being edited.
                        <PaperWidget
                            title={props.label}
                            onPress={props.oneCell ? retry() : undefined}
                            pressLabel={props.oneCell && retry() ? t("common.retry") : undefined}
                        >
                            <PaperWidgetMessage
                                title={status().kind === "unavailable" ? t("widgetTile.unavailable") : t("widgetTile.loading")}
                                description={(status() as { message: string }).message}
                                hint={(status() as { message: string }).message}
                                tone={status().kind === "unavailable" ? "warning" : undefined}
                            >
                                <Show when={!props.oneCell && retry()}>
                                    {(again) => (
                                        <PaperButton size="tiny" variant="text" onClick={() => again()()}>{t("common.retry")}</PaperButton>
                                    )}
                                </Show>
                                <Show when={!props.oneCell && status().kind === "unavailable"}>
                                    <PaperButton size="tiny" variant="text" onClick={props.onRemove}>{t("widgetTile.remove")}</PaperButton>
                                </Show>
                            </PaperWidgetMessage>
                        </PaperWidget>
                    }
                >
                    <Show when={props.live}>{props.children}</Show>
                </Show>
            </div>
            <Show when={props.editing}>
                <div
                    class={styles.editOverlay}
                    tabindex="0"
                    role="button"
                    aria-roledescription={t("widgetTile.movable")}
                    aria-label={t("widgetTile.editLabel", { name: props.label, size: props.sizeLabel })}
                    onPointerDown={props.onPointerDown}
                    onKeyDown={props.onKeyDown}
                    onFocus={props.onFocus}
                >
                    <PaperButton
                        size="tiny"
                        icon
                        class={styles.removeBadge}
                        aria-label={t("widgetTile.removeNamed", { name: props.label })}
                        onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                        onClick={props.onRemove}
                    >
                        remove
                    </PaperButton>
                </div>
            </Show>
        </div>
    );
};

export default WidgetTile;
