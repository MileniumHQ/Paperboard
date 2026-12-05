// One call to a peer's daemon: dialed at these addresses at once, under its
// pinned certificate, signed in with the token both work out.
import { PROTOCOL_VERSION } from "../core/protocol";
import { dialPinned } from "../security/pinnedDial";
import { HANDSHAKE_TIMEOUT_MS, MAX_WS_PAYLOAD } from "../server/wsFrames";

export interface PeerEndpoint {
    hosts: string[];
    port: number;
    /** the peer's certificate */
    cert: string;
    /** what the peer lets this computer in with */
    token: string;
}

/** The peer answered, and refused. */
export class PeerRefusal extends Error {
    constructor(message: string, readonly code: string | undefined) {
        super(message);
    }
}

/** Throws PeerRefusal when the peer answered with an error, anything else when it couldn't be asked. */
export async function askPeer(peer: PeerEndpoint, action: string, params: Record<string, unknown> = {}): Promise<{ answer: unknown; host: string; port: number }> {
    const { socket, host } = await dialPinned(peer.hosts, peer.port, peer.cert, { timeoutMs: HANDSHAKE_TIMEOUT_MS, maxPayload: MAX_WS_PAYLOAD, token: peer.token }).result;
    try {
        const answer = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("The other computer didn't answer in time")), HANDSHAKE_TIMEOUT_MS);
            const settle = (done: () => void) => {
                clearTimeout(timer);
                done();
            };
            socket.on("error", (err) => settle(() => reject(err)));
            socket.on("close", () => settle(() => reject(new Error("The other computer closed the connection"))));
            socket.on("message", (raw) => settle(() => {
                try {
                    const answer = JSON.parse(raw.toString()) as { id?: unknown; result?: unknown; error?: string; code?: string };
                    if (answer.id !== 1) reject(new Error("The other computer answered with something else"));
                    else if (answer.error) reject(new PeerRefusal(answer.error, answer.code));
                    else resolve(answer.result);
                } catch (err) {
                    reject(err);
                }
            }));
            socket.send(JSON.stringify({ id: 1, action, params: { ...params, token: peer.token, v: PROTOCOL_VERSION } }));
        });
        return { answer, host, port: peer.port };
    } finally {
        socket.terminate();
    }
}
