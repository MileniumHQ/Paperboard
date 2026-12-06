// "ws-pinnable" is the npm ws client under a second name (see pinnedDial.ts)
declare module "ws-pinnable" {
    import WebSocket from "ws";
    export default WebSocket;
}
