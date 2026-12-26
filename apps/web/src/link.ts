// The connection to a computer, made again whenever it breaks.
import { createSignal } from "solid-js";
import { bytesOf, CONTROL, jsonOf, pack, Unpacker, type Frame } from "./wire";

const PROTOCOL = 1;
/** The panel that's Paperboard's own settings. It opens from Home's corner. */
export const SETTINGS = "settings";
/** The one that has the widgets, which the launcher is over. */
export const HOME = "home";
const PING = 15_000;
/** How long the answer to a ping may take. */
const PONG = 8_000;
const WAITS = [250, 500, 1000, 2000, 5000, 10_000];

export interface PanelInfo {
    id: string;
    /** By language, as is what it is. */
    name: Record<string, string>;
    description: Record<string, string>;
    version: string;
    icon: string;
    /** Someone has it not run on this computer. */
    disabled: boolean;
}

export interface ComputerInfo {
    id: string;
    name: string;
}

/** Why a panel shows nothing anymore. */
export type Loss = { is: "noPanel" | "disabled" | "slow" | "stopped" } | { is: "failed"; detail: string };

/** How Paperboard looks on this computer. */
export interface Preferences {
    darkMode: "system" | "light" | "dark";
    disableAnimations?: boolean;
    disableBlur?: boolean;
    language?: string;
}

export type Control =
    | { is: "welcome"; computer: string; version: string; views: number; key: string }
    | { is: "panels"; panels: PanelInfo[] }
    | { is: "icon"; panel: string; data: string }
    | { is: "preferences"; preferences: Preferences }
    | { is: "computers"; own: ComputerInfo; others: ComputerInfo[] }
    | { is: "openView"; view: number }
    | { is: "viewLost"; view: number; why: Loss }
    | { is: "refused"; reason: "version" | "pass" | "mistake"; why: string }
    | { is: "pong" };

/** `away` is after a connection that worked broke. */
export type State = "connecting" | "open" | "away" | "refused";

/** What carries the connection's bytes both ways, in whatever pieces. */
export interface Line {
    send(bytes: Uint8Array<ArrayBuffer>): void;
    close(): void;
}

/** Begins one. It's told once it's there, what comes, and once when it's gone or never came. */
export type Opens = (on: { open(): void; bytes(bytes: Uint8Array): void; close(): void }) => Line;

/** To the computer that a page came from. */
export const socketTo = (address: string): Opens => (on) => {
    const socket = new WebSocket(address);
    socket.binaryType = "arraybuffer";
    socket.onopen = on.open;
    socket.onclose = on.close;
    socket.onmessage = ({ data }) => on.bytes(new Uint8Array(data));
    return { send: (bytes) => socket.readyState === WebSocket.OPEN && socket.send(bytes), close: () => socket.close() };
};

/** `pass` is empty when whoever comes this way is known already. */
export function connect(opens: Opens, pass: string, heard: { control(message: Control): void; frame(frame: Frame): void }) {
    const [state, setState] = createSignal<State>("connecting");
    let line: Line | undefined;
    let key = "";
    let tries = 0;
    let next: ReturnType<typeof setTimeout> | undefined;
    let pong: ReturnType<typeof setTimeout> | undefined;

    const send = (bytes: Uint8Array<ArrayBuffer>) => line?.send(bytes);
    const say = (message: object) => send(pack(CONTROL, 0, bytesOf(JSON.stringify(message))));

    const again = () => {
        clearTimeout(pong);
        pong = undefined;
        line = undefined;
        if (state() === "refused") return;
        if (state() === "open") setState("away");
        clearTimeout(next);
        next = setTimeout(open, WAITS[Math.min(tries++, WAITS.length - 1)]);
    };
    /** A line can be dead for minutes before the browser says so. */
    const ping = () => {
        if (state() !== "open" || pong !== undefined) return;
        say({ is: "ping" });
        pong = setTimeout(() => {
            const dead = line;
            again();
            dead?.close();
        }, PONG);
    };

    function open() {
        clearTimeout(next);
        const unpacker = new Unpacker();
        const bytes = (bytes: Uint8Array) => {
            if (line !== own) return;
            for (const frame of unpacker.take(bytes)) {
                if (frame.kind !== CONTROL) {
                    heard.frame(frame);
                    continue;
                }
                const message: Control = jsonOf(frame);
                if (message.is === "pong") {
                    clearTimeout(pong);
                    pong = undefined;
                    continue;
                }
                if (message.is === "welcome") {
                    key = message.key;
                    tries = 0;
                    setState("open");
                }
                if (message.is === "refused") setState("refused");
                heard.control(message);
            }
        };
        const own: Line = opens({
            open: () => say({ is: "helloApp", protocol: PROTOCOL, pass, again: key }),
            bytes,
            close: () => line === own && again(),
        });
        line = own;
    }

    setInterval(ping, PING);
    // A computer that slept or changed networks finds out at once
    const look = () => {
        if (document.visibilityState !== "visible") return;
        if (line) ping();
        else if (state() !== "refused") {
            tries = 0;
            open();
        }
    };
    addEventListener("online", look);
    document.addEventListener("visibilitychange", look);
    open();
    return { state, send, say };
}
