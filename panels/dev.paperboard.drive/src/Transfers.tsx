// What's on its way into one place, under its files: the uploads this window
// sends, and the copies and moves its computer is making. One that failed
// stays, with why, until it's dismissed.
import { createMemo, For, Show, type JSX } from "solid-js";
import { formatByteProgress, PaperButton, PaperFlex, PaperIcon, PaperProgress, PaperText, showError } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { shortName } from "./lib/contract";
import type { PlacedTransfer } from "./places";
import type { PlaceView } from "./placeView";
import styles from "./Browser.module.css";

const items = (transfer: Pick<PlacedTransfer, "name" | "count">) => (transfer.count === 1 ? `“${shortName(transfer.name)}”` : `${transfer.count} items`);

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

export const VERBS = { copy: "Copying", move: "Moving", zip: "Packing", restore: "Restoring" };
const ICONS = { copy: "content_copy", move: "drive_file_move", zip: "folder_zip", restore: "history" };
const FAILED = { copy: "copy", move: "move", zip: "download", restore: "restore" };

export default function Transfers(props: { view: PlaceView; transfers: readonly PlacedTransfer[] }) {
    const uploads = createMemo(() => {
        const jobs = props.view.uploads.jobs();
        return { count: jobs.length, sent: jobs.reduce((n, j) => n + j.sent, 0), size: jobs.reduce((n, j) => n + j.size, 0), first: jobs[0]?.name ?? "" };
    });
    async function stop(transfer: PlacedTransfer) {
        try {
            await driveOn(transfer.computer).calls.stopTransfer({ id: transfer.id });
        } catch (err) {
            showError(`Couldn't stop ${items(transfer)}`, err);
        }
    }
    return (
        <>
            <Show when={uploads().count > 0}>
                <Row
                    icon="upload"
                    title={uploads().count === 1 ? `Uploading “${shortName(uploads().first)}”` : `Uploading ${uploads().count} files`}
                    done={uploads().sent}
                    total={uploads().size}
                    action="Cancel"
                    onAction={() => props.view.uploads.cancel()}
                />
            </Show>
            <For each={props.transfers}>
                {(transfer) => (
                    <Row
                        icon={transfer.error !== undefined ? "error" : ICONS[transfer.effect]}
                        failed={transfer.error !== undefined}
                        title={transfer.error !== undefined ? `Couldn't ${FAILED[transfer.effect]} ${items(transfer)}` : `${VERBS[transfer.effect]} ${items(transfer)}`}
                        note={transfer.error}
                        done={transfer.done}
                        total={transfer.total}
                        action={transfer.error !== undefined ? "Dismiss" : "Cancel"}
                        onAction={transfer.error !== undefined || transfer.cancelable ? () => void stop(transfer) : undefined}
                    />
                )}
            </For>
        </>
    );
}
