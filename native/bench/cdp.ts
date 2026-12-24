// Minimal Chrome DevTools Protocol client for the bench scripts (Bun's WebSocket).
export type Target = { id: string; type: string; url: string; title: string; webSocketDebuggerUrl: string };

export async function targets(port: number): Promise<Target[]> {
    return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Target[];
}

export class Cdp {
    private id = 0;
    private waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
    private listeners = new Map<string, Set<(p: any, session?: string) => void>>();
    private constructor(private ws: WebSocket) {
        ws.onmessage = (e) => {
            const m = JSON.parse(String(e.data));
            if (m.id !== undefined) {
                const w = this.waiting.get(m.id);
                this.waiting.delete(m.id);
                if (m.error) w?.no(new Error(m.error.message));
                else w?.ok(m.result);
            } else for (const f of this.listeners.get(m.method) ?? []) f(m.params, m.sessionId);
        };
    }
    static async connect(url: string): Promise<Cdp> {
        const ws = new WebSocket(url);
        await new Promise<void>((ok, no) => { ws.onopen = () => ok(); ws.onerror = () => no(new Error(`can't open ${url}`)); });
        return new Cdp(ws);
    }
    send(method: string, params: object = {}, sessionId?: string): Promise<any> {
        const id = ++this.id;
        return new Promise((ok, no) => {
            this.waiting.set(id, { ok, no });
            this.ws.send(JSON.stringify({ id, method, params, sessionId }));
        });
    }
    on(method: string, f: (p: any, session?: string) => void): void {
        if (!this.listeners.has(method)) this.listeners.set(method, new Set());
        this.listeners.get(method)!.add(f);
    }
    off(method: string, f: (p: any, session?: string) => void): void {
        this.listeners.get(method)?.delete(f);
    }
    /** Evaluates an expression (awaiting a promise) and returns its value. */
    async eval<T = any>(expression: string, sessionId?: string, contextId?: number): Promise<T> {
        const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true, contextId }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value as T;
    }
    async screenshot(path: string, sessionId?: string): Promise<void> {
        const r = await this.send("Page.captureScreenshot", {}, sessionId);
        await Bun.write(path, Buffer.from(r.data, "base64"));
    }
    close(): void { this.ws.close(); }
}

export async function page(port: number): Promise<Cdp> {
    const t = (await targets(port)).find((t) => t.type === "page" && t.url.includes("/index.html"));
    if (!t) throw new Error("no shell page");
    return Cdp.connect(t.webSocketDebuggerUrl);
}
