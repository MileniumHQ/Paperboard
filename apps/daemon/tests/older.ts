// What v0.5's daemon answers whoever asks it to prove itself, with its own code. Prints its port.
import { DAEMON_CHALLENGE_HEADER, DAEMON_PROOF_TYPE, daemonProof } from "../../../target/v0.5/apps/daemon/src/security/handshake";

const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, server) => (server.upgrade(request, { data: request.headers.get(DAEMON_CHALLENGE_HEADER) }) ? undefined : new Response(null, { status: 400 })),
    websocket: { data: "" as string | null, open: (socket) => void socket.send(JSON.stringify({ type: DAEMON_PROOF_TYPE, proof: daemonProof("its token", socket.data!) })), message: () => {} },
});
console.log(server.port);
