// Hands a file that the page is getting to the browser's own downloads while it comes. The page sends its
// bytes, and only as fast as they're written.
const saves = new Map();

addEventListener("install", () => skipWaiting());
addEventListener("activate", (event) => event.waitUntil(clients.claim()));

addEventListener("message", ({ data, ports: [port] }) => {
    // One without a file only keeps this running
    if (!data.id) return;
    saves.set(data.id, { ...data, port });
    port.postMessage("ready");
});

addEventListener("fetch", (event) => {
    const id = new URL(event.request.url).pathname.match(/^\/save\/(.+)$/)?.[1];
    if (!id) return;
    const save = saves.get(id);
    saves.delete(id);
    if (!save) return event.respondWith(new Response(null, { status: 404 }));
    const { name, size, port } = save;
    const body = new ReadableStream({
        start(to) {
            port.onmessage = ({ data }) => {
                if (data.bytes) to.enqueue(data.bytes);
                else if (data.why) to.error(new Error(data.why));
                else to.close();
            };
        },
        pull: () => port.postMessage("more"),
        cancel: () => port.postMessage("stop"),
    });
    const headers = {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    };
    if (size !== null) headers["Content-Length"] = size;
    event.respondWith(new Response(body, { headers }));
});
