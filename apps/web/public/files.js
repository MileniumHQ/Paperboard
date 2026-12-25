// Gives files that the page is getting an address: for the browser's own downloads, which write them while
// they come, and for its players, which ask for the part they need. The page sends the bytes, and only as
// fast as they're wanted.
const pages = new Map();

addEventListener("install", () => skipWaiting());
addEventListener("activate", (event) => event.waitUntil(clients.claim()));

addEventListener("message", (event) => {
    const { id, gone } = event.data;
    if (gone) pages.delete(gone);
    // One without a file only keeps this running
    if (!id) return;
    const [port] = event.ports;
    pages.set(id, port);
    // A page that was loaded past its cache isn't this one's until then
    event.waitUntil(clients.claim().then(() => port.postMessage("ready")));
});

addEventListener("fetch", (event) => {
    const id = new URL(event.request.url).pathname.match(/^\/file\/(.+)$/)?.[1];
    if (id) event.respondWith(answer(pages.get(id), event.request.headers.get("Range")));
});

async function answer(page, range) {
    if (!page) return new Response(null, { status: 404 });
    const [, first, last] = range?.match(/^bytes=(\d+)-(\d*)$/) ?? [];
    const from = Number(first ?? 0);
    const { port1: port, port2: theirs } = new MessageChannel();
    const about = new Promise((heard) => (port.onmessage = ({ data }) => heard(data)));
    page.postMessage({ from, upto: last ? Number(last) + 1 : null }, [theirs]);
    const { why, name, size, type, save } = await about;
    if (why) return new Response(why, { status: 404 });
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
    const headers = { "Content-Type": type, "X-Content-Type-Options": "nosniff" };
    if (save) headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
    if (size === null) return new Response(body, { headers });
    const end = Math.min(size, last ? Number(last) + 1 : size);
    headers["Accept-Ranges"] = "bytes";
    headers["Content-Length"] = Math.max(0, end - from);
    if (first === undefined) return new Response(body, { headers });
    headers["Content-Range"] = `bytes ${from}-${end - 1}/${size}`;
    return new Response(body, { status: 206, headers });
}
