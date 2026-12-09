import { computerAddress, type ComputerInfo } from "../../lib/shell";
import styles from "./ComputerState.module.css";

type State = "connected" | "connecting" | "unavailable";

const WORDS: Record<State, string> = { connected: "Connected", connecting: "Connecting…", unavailable: "Unavailable" };

/** Unavailable once an attempt failed, whatever is tried behind it. */
export function computerState(computer: Pick<ComputerInfo, "status">): State {
    return computer.status.connected ? "connected" : computer.status.error ? "unavailable" : "connecting";
}

/**
 * What a connected computer on another Paperboard Server version waits for:
 * the updates bring the side that is behind level, and its panels open then.
 */
export function updatingMessage(computer: Pick<ComputerInfo, "name" | "status">): string | undefined {
    const mismatch = computer.status.versionMismatch;
    if (!mismatch) return undefined;
    return mismatch.updating === "server"
        ? `${computer.name} is updating to Paperboard ${mismatch.local}. Its panels open once it's done.`
        : `${computer.name} runs a newer Paperboard (${mismatch.remote}). Its panels open once this Paperboard updates.`;
}

/** Paired by an earlier Paperboard (before every computer paired with every other): it can't be reached until it's set up again. */
export const needsPairing = (computer: Pick<ComputerInfo, "isLocal" | "via" | "sharedId">) => !computer.isLocal && !computer.via && !computer.sharedId;

/** what a computer an earlier Paperboard paired needs, said where it shows */
export const EARLIER_PAPERBOARD = "It was paired by an earlier Paperboard. Set it up again from Add Computer to update it; its panels and files stay.";

/** Its .local name or IP, without the port. */
export const shortAddress = (computer: ComputerInfo) =>
    computer.via ? computerAddress(computer) : computer.isLocal ? computer.networkAddress || computer.host : computer.host;

/** "Connected - studio.local", after a dot that says the same in color. */
export default function ComputerState(props: { computer: ComputerInfo }) {
    const state = () => (needsPairing(props.computer) ? "unavailable" : computerState(props.computer));
    // connected, but on another version until the updates bring it level
    const updating = () => state() === "connected" && Boolean(props.computer.status.versionMismatch);
    const words = () => (needsPairing(props.computer) ? "Needs to be set up again" : updating() ? "Updating…" : WORDS[state()]);
    return (
        <span class={styles.state}>
            <span class={styles.dot} classList={{ [styles.connected!]: state() === "connected" && !updating(), [styles.unavailable!]: state() === "unavailable" }} aria-hidden="true" />
            <span class={styles.text}>{words()} - {shortAddress(props.computer)}</span>
        </span>
    );
}
