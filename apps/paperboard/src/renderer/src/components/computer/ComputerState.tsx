import { createMemo } from "solid-js";
import { computerAddress, type ComputerInfo } from "../../lib/shell";
import { computerIcon, PaperIcon } from "@mileniumhq/paperui";
import styles from "./ComputerState.module.css";

type State = "connected" | "connecting" | "unavailable";

const WORDS: Record<State, string> = { connected: "Connected", connecting: "Connecting…", unavailable: "Unavailable" };

/** Unavailable once an attempt failed, whatever is tried behind it. */
export function computerState(computer: Pick<ComputerInfo, "status">): State {
    return computer.status.connected ? "connected" : computer.status.error ? "unavailable" : "connecting";
}

/** Its .local name or IP, without the port. */
const shortAddress = (computer: ComputerInfo) =>
    computer.via ? computerAddress(computer) : computer.isLocal ? computer.networkAddress || computer.host : computer.host;

/** "Connected - studio.local", after a dot that says the same in color. */
export default function ComputerState(props: { computer: ComputerInfo }) {
    const state = () => computerState(props.computer);
    return (
        <span class={styles.state}>
            <span class={styles.dot} classList={{ [styles.connected!]: state() === "connected", [styles.unavailable!]: state() === "unavailable" }} aria-hidden="true" />
            <span class={styles.text}>{WORDS[state()]} - {shortAddress(props.computer)}</span>
        </span>
    );
}

/** A computer's icon at the head of a row. */
export function ComputerGlyph(props: { computer: ComputerInfo }) {
    const icon = createMemo(() => computerIcon({ name: props.computer.name, isThis: props.computer.isLocal }));
    return <span class={styles.icon}>{typeof icon() === "string" ? <PaperIcon zeroHeight>{icon()}</PaperIcon> : icon()}</span>;
}
