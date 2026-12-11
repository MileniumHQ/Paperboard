import { createEffect, createMemo, createSignal, For, on, Show, type Component } from "solid-js";
import { PaperButton, PaperList, PaperListItem, PaperListLabel, PaperLoader, PaperPopover, formatBytes, showError } from "@mileniumhq/paperui";
import {
    batchPercent,
    holdGroupReason,
    holdGroupTitle,
    listOf,
    type UpdateHoldGroup,
    type UpdateItem,
    type UpdateQueueState,
} from "../../../../shared/updateQueue";
import { updateName } from "../../hooks/useUpdateQueue";
import { createUpdateBatch } from "./updateBatch";
import { t } from "../../../../shared/lang";

/** what the list says under an item's name */
export function itemDetail(item: UpdateItem): string {
    switch (item.status) {
        case "queued":
            return t("updates.waiting");
        case "done":
            return item.version ? t("updates.updatedTo", { version: item.version }) : t("updates.updated");
        case "held":
            return t("updates.waitingForUse");
        case "awaiting-restart":
            return t("updates.restartIt");
        case "failed":
            return item.error ?? t("updates.couldntUpdate");
    }
    if (item.stage === "stopping") return t("updates.stopping");
    if (item.stage === "installing") return t("updates.installing");
    if (item.bytesLoaded !== null && item.bytesTotal) return t("updates.downloadingBytes", { loaded: formatBytes(item.bytesLoaded), total: formatBytes(item.bytesTotal) });
    if (item.percent !== null) return t("updates.downloadingPercent", { percent: item.percent });
    return t("updates.downloading");
}

function itemLoader(item: UpdateItem) {
    if (item.status === "done") return "success" as const;
    if (item.status === "failed") return "error" as const;
    if (item.status === "queued" || item.status === "held" || item.status === "awaiting-restart") return "waiting" as const;
    return item.percent === null ? ("indeterminate" as const) : ("loading" as const);
}

function HoldRow(props: { group: UpdateHoldGroup; onRelease: (keys: string[]) => Promise<void> }) {
    const [busy, setBusy] = createSignal(false);
    const release = async () => {
        setBusy(true);
        try {
            await props.onRelease(props.group.keys);
        } catch (err) {
            showError(t("updates.failed", { name: listOf(props.group.names) }), err);
        } finally {
            setBusy(false);
        }
    };
    return (
        <PaperListItem
            value={props.group.keys.join("\u0000")}
            loaderStatus="waiting"
            description={holdGroupReason(props.group)}
            actions={
                <PaperButton size="small" disabled={busy()} onClick={() => void release()}>
                    {t("updates.stopAndUpdate")}
                </PaperButton>
            }
        >
            {holdGroupTitle(props.group)}
        </PaperListItem>
    );
}

/**
 * The update button: a small loader counting the updates left.
 * It opens a popover listing them; a finished batch shows how it went, then
 * the button goes, unless updates are held back by what is using them.
 */
const UpdatesButton: Component<{
    state: UpdateQueueState;
    onRelease: (keys: string[]) => Promise<void>;
}> = (props) => {
    let button: HTMLButtonElement | undefined;
    const [open, setOpen] = createSignal(false);
    const { pending, groups, finished, visible } = createUpdateBatch(() => props.state);
    // a held item is said by its group, with its button
    const items = createMemo(() => props.state.items.filter((item) => item.status !== "held"));
    // every update of the queue is a new copy of it: rows follow their key,
    // not the copy, so a row (its loader, a busy button) lives as long as
    // its update is listed instead of being made again on every tick
    const itemByKey = createMemo(() => new Map(items().map((item) => [item.key, item])));
    const groupByKey = createMemo(() => new Map(groups().map((group) => [group.keys.join("\u0000"), group])));
    // a list that went with its button doesn't come back open with the next one
    createEffect(on(visible, (shows) => {
        if (!shows) setOpen(false);
    }));

    // a batch that ends with updates held back says so without being asked
    createEffect(on(
        () => (pending() === 0 ? props.state.holds.map((h) => h.key).join("\u0000") : ""),
        (keys, before) => {
            if (keys && keys !== before) setOpen(true);
        },
    ));

    const loaderStatus = () => {
        const done = finished();
        // an update that runs once its computer restarts still waits
        if (done === "awaiting-restart") return "waiting" as const;
        if (done) return done;
        if (pending() === 0) return "waiting" as const;
        return batchPercent(props.state) === null ? ("indeterminate" as const) : ("loading" as const);
    };
    const count = () => (finished() ? undefined : pending() > 0 ? pending() : groups().length);
    const label = () => {
        if (pending() > 0) return t("updates.left", { count: pending() });
        if (finished() === "error") return t("updates.someFailed");
        if (finished() === "awaiting-restart") return t("updates.someAfterRestart");
        if (finished()) return t("updates.finished");
        return t("updates.waitingCount", { count: groups().length });
    };

    return (
        <Show when={visible()}>
            <PaperButton
                ref={button}
                size="tiny"
                icon
                variant="text"
                title={label()}
                aria-label={label()}
                aria-expanded={open()}
                onClick={() => setOpen(!open())}
            >
                <PaperLoader size="small" loaderStatus={loaderStatus()} percent={batchPercent(props.state) ?? 0}>
                    {count()}
                </PaperLoader>
            </PaperButton>
            <PaperPopover open={open()} anchor={button} onClose={() => setOpen(false)} title={t("updates.title")} flush>
                <PaperList selectable={false} borderless fullWidth scrollable={false}>
                    <For each={[...itemByKey().keys()]}>
                        {(key) => (
                            <Show when={itemByKey().get(key)}>
                                {(item) => (
                                    <PaperListItem
                                        value={key}
                                        loaderStatus={itemLoader(item())}
                                        percent={item().percent ?? 0}
                                        description={itemDetail(item())}
                                    >
                                        {updateName(item())}
                                    </PaperListItem>
                                )}
                            </Show>
                        )}
                    </For>
                    <Show when={groups().length > 0}>
                        <PaperListLabel>{t("updates.waiting")}</PaperListLabel>
                    </Show>
                    <For each={[...groupByKey().keys()]}>
                        {(key) => (
                            <Show when={groupByKey().get(key)}>
                                {(group) => <HoldRow group={group()} onRelease={props.onRelease} />}
                            </Show>
                        )}
                    </For>
                </PaperList>
            </PaperPopover>
        </Show>
    );
};

export default UpdatesButton;
