// Frame limits shared by the RPC sockets and the tunnels they carry.
import { WebSocket } from "ws";

export const MAX_WS_PAYLOAD = 20 * 1024 * 1024;
// What a socket from the network may send before it signs in, unless its
// upgrade already carries a credential (UPGRADE_TOKEN_HEADER): enough for
// pairing and the shared list it brings (Peers.invite refuses a larger
// one), not enough for a few hundred sockets that never sign in to fill
// this computer's memory.
export const PRE_AUTH_MAX_PAYLOAD = 1024 * 1024;
/** the credential a client dialing over the network sends with its upgrade, so its socket takes full-size frames from the start */
export const UPGRADE_TOKEN_HEADER = "x-paperboard-token";
const MAX_WS_BUFFERED_BYTES = 32 * 1024 * 1024;
export const HANDSHAKE_TIMEOUT_MS = 10_000;

// Include the next frame in the budget: a bounded frame must not overshoot
// the socket's cumulative queue limit. Callers own slow-consumer teardown.
export function sendBounded(socket: WebSocket, payload: string): boolean {
    if (socket.readyState !== WebSocket.OPEN) return false;
    if (socket.bufferedAmount + Buffer.byteLength(payload) > MAX_WS_BUFFERED_BYTES) return false;
    socket.send(payload);
    return true;
}
