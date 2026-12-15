import styles from "./index.module.css";
import { children, createSignal, Show, type JSX, type ParentProps } from "solid-js";
import { PaperLoader } from "../PaperLoader";
import { PaperText } from "../PaperText";
import { cx } from "../../utils/cx";

export interface PaperDropZoneProps {
    /** what pressing or dropping does ("Choose image"): its accessible name and tooltip */
    label: string;
    /** pressed: ask for a file the usual way, such as a file picker */
    onPick: () => void;
    /** files were dropped on it; the caller decides which it takes, and says so when none */
    onDrop: (files: File[]) => void;
    /** what it shows fills it edge to edge (a picture): a solid hairline instead of the dashed outline, and its label over it on hover */
    filled?: boolean;
    /** what was given is still arriving: a loader over it, and it can't be pressed or dropped on */
    busy?: boolean;
    /** over its top-right corner on a chip of the surface, outside its press: quiet buttons, such as a text-variant Remove */
    actions?: JSX.Element;
    class?: string;
}

/** A place to press or drop a file: a dashed outline when empty, or what it holds (a picture), with the same two ways to change it. */
export function PaperDropZone(props: ParentProps<PaperDropZoneProps>) {
    const [over, setOver] = createSignal(false);
    const actions = children(() => props.actions);
    // entering a child fires another dragenter before the parent's dragleave
    let depth = 0;
    const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") === true;

    return (
        <div
            class={cx(styles.PaperDropZone, props.filled && styles.filled, over() && styles.over, props.class)}
            aria-busy={props.busy ? "true" : undefined}
            onDragEnter={(e) => {
                if (!carriesFiles(e) || props.busy) return;
                e.preventDefault();
                depth++;
                setOver(true);
            }}
            onDragOver={(e) => {
                if (!carriesFiles(e)) return;
                e.preventDefault();
                e.dataTransfer!.dropEffect = props.busy ? "none" : "copy";
            }}
            onDragLeave={(e) => {
                if (!carriesFiles(e) || depth === 0) return;
                depth--;
                if (depth === 0) setOver(false);
            }}
            onDrop={(e) => {
                if (!carriesFiles(e)) return;
                e.preventDefault();
                depth = 0;
                setOver(false);
                const files = [...(e.dataTransfer?.files ?? [])];
                if (!props.busy && files.length > 0) props.onDrop(files);
            }}
        >
            <button
                type="button"
                class={styles.press}
                aria-label={props.label}
                title={props.label}
                onClick={() => {
                    if (!props.busy) props.onPick();
                }}
            >
                {props.children}
                <Show when={props.filled}>
                    <span class={styles.scrim} aria-hidden="true">
                        <PaperText preset="label">{props.label}</PaperText>
                    </span>
                </Show>
            </button>
            <Show when={actions.toArray().length > 0}>
                <div class={styles.actions}>{actions()}</div>
            </Show>
            <Show when={props.busy}>
                <div class={styles.busy}>
                    <PaperLoader size="small" loaderStatus="indeterminate" delay={150} />
                </div>
            </Show>
        </div>
    );
}
