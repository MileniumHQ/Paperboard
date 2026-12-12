// What's on its way into one place, under its files: the uploads this window
// sends, and the copies and moves its computer is making. One that failed
// stays, with why, until it's dismissed.
import { createMemo, For, Show, type JSX } from "solid-js";
import { formatByteProgress, PaperButton, PaperFlex, PaperIcon, PaperProgress, PaperText, showError } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { shortName } from "./lib/contract";
import { t } from "./lang";
import type { PlacedTransfer } from "./places";
import type { PlaceView } from "./placeView";
import styles from "./Browser.module.css";

const items = (transfer: Pick<PlacedTransfer, "name" | "count">) => (transfer.count === 1 ? t("files.named", { name: shortName(transfer.name) }) : t("files.items", { count: transfer.count }));

/** What a transfer is doing, or what it couldn't do. */
function transferTitle(transfer: PlacedTransfer): string {
    const what = items(transfer);
    const failed = transfer.error !== undefined;
    switch (transfer.effect) {
        case "copy":
            return failed ? t("files.copyFailed", { what }) : t("transfers.copying", { what });
        case "move":
            return failed ? t("files.moveFailed", { what }) : t("transfers.moving", { what });
        case "zip":
            return failed ? t("files.downloadFailed", { what }) : t("transfers.packing", { what });
        case "restore":
            return failed ? t("files.restoreFailed", { what }) : t("transfers.restoring", { what });
    }
}

function Row(props: { icon: string; failed?: boolean; title: string; note?: string; done?: number; total?: number; action: string; onAction?: () => void }): JSX.Element {
    return (
        <PaperFlex direction="row" align="center" gap="full" class={styles.uploads} classList={{ [styles.failed]: props.failed }} role={props.failed ? "alert" : "status"}>
            <PaperIcon class={styles.uploadsIcon}>{props.icon}</PaperIcon>
            <PaperFlex direction="column" gap="onefourth" flex minWidth={0}>
                <PaperText preset="label" truncate>
                    {props.title}
                </PaperText>
                <Show when={!props.failed} fallback={<PaperText preset="caption" color="text-muted">{props.note}</PaperText>}>
                    <PaperProgress value={props.total ? props.done : undefined} max={props.total || undefined} />
                </Show>
            </PaperFlex>
            <Show when={!props.failed && props.total}>
                <PaperText preset="caption" color="text-muted" class={styles.wideOnly}>
                    {formatByteProgress(props.done ?? 0, props.total!)}
                </PaperText>
            </Show>
            <Show when={props.onAction}>
                <PaperButton size="small" variant="text" onClick={() => props.onAction!()}>
                    {props.action}
                </PaperButton>
            </Show>
        </PaperFlex>
    );
}

const ICONS = { copy: "content_copy", move: "drive_file_move", zip: "folder_zip", restore: "history" };

export default function Transfers(props: { view: PlaceView; transfers: readonly PlacedTransfer[] }) {
    const uploads = createMemo(() => {
        const jobs = props.view.uploads.jobs();
        return { count: jobs.length, sent: jobs.reduce((n, j) => n + j.sent, 0), size: jobs.reduce((n, j) => n + j.size, 0), first: jobs[0]?.name ?? "" };
    });
    async function stop(transfer: PlacedTransfer) {
        try {
            await driveOn(transfer.computer).calls.stopTransfer({ id: transfer.id });
        } catch (err) {
            showError(t("transfers.stopFailed", { what: items(transfer) }), err);
        }
    }
    return (
        <>
            <Show when={uploads().count > 0}>
                <Row
                    icon="upload"
                    title={uploads().count === 1 ? t("transfers.uploadingNamed", { name: shortName(uploads().first) }) : t("transfers.uploading", { count: uploads().count })}
                    done={uploads().sent}
                    total={uploads().size}
                    action={t("common.cancel")}
                    onAction={() => props.view.uploads.cancel()}
                />
            </Show>
            <For each={props.transfers}>
                {(transfer) => (
                    <Row
                        icon={transfer.error !== undefined ? "error" : ICONS[transfer.effect]}
                        failed={transfer.error !== undefined}
                        title={transferTitle(transfer)}
                        note={transfer.error}
                        done={transfer.done}
                        total={transfer.total}
                        action={transfer.error !== undefined ? t("transfers.dismiss") : t("common.cancel")}
                        onAction={transfer.error !== undefined || transfer.cancelable ? () => void stop(transfer) : undefined}
                    />
                )}
            </For>
        </>
    );
}
