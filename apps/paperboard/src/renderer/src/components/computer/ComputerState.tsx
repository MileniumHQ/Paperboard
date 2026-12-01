import { computerAddress, type ComputerInfo } from "../../lib/shell";
import styles from "./ComputerState.module.css";

type State = "connected" | "connecting" | "unavailable";

const WORDS: Record<State, string> = { connected: "Connected", connecting: "Connecting…", unavailable: "Unavailable" };

/** Unavailable once an attempt failed, whatever is tried behind it. */
export function computerState(computer: Pick<ComputerInfo, "status">): State {
    return computer.status.connected ? "connected" : computer.status.error ? "unavailable" : "connecting";
}

/** Paired before every computer paired with every other: its panels can't be reached until it's paired again. */
export const needsPairing = (computer: ComputerInfo) => !computer.isLocal && !computer.via && !computer.sharedId;

/** Its .local name or IP, without the port. */
const shortAddress = (computer: ComputerInfo) =>
    computer.via ? computerAddress(computer) : computer.isLocal ? computer.networkAddress || computer.host : computer.host;

/** "Connected - studio.local", after a dot that says the same in color. */
export default function ComputerState(props: { computer: ComputerInfo }) {
    const state = () => (needsPairing(props.computer) ? "unavailable" : computerState(props.computer));
    return (
        <span class={styles.state}>
            <span class={styles.dot} classList={{ [styles.connected!]: state() === "connected", [styles.unavailable!]: state() === "unavailable" }} aria-hidden="true" />
            <span class={styles.text}>{needsPairing(props.computer) ? "Needs to be re-paired" : WORDS[state()]} - {shortAddress(props.computer)}</span>
        </span>
    );
}
