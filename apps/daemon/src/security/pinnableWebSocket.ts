/// <reference path="./wsPinnable.d.ts" />
// The npm ws client, for connections that pin a certificate, under a second
// name, "ws-pinnable". Bun swaps the "ws" name itself for its native
// WebSocket, which ignores the TLS options and checks the certificate against
// the URL's host, so it cannot pin a daemon's self-signed certificate. Under
// its own name the client is bundled like any package: into the compiled
// crane, into the app, and loaded as it is in tests.
export { default as PinnableWebSocket } from "ws-pinnable";
