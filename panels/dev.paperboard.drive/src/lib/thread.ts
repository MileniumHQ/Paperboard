// Work done on a thread of its own, one job at a time, so Drive answers
// everything else meanwhile. The thread begins with the first job and ends
// once it has had nothing to do for a while: what it loads takes hundreds of
// megabytes. A job that fails may leave what it used broken, so the next one
// gets a new thread.
import { parentPort, Worker } from "node:worker_threads";

const IDLE_MS = 30_000;

type Asked<Job> = { id: number; job: Job };
type Answer<Result> = { id: number; result: Result } | { id: number; error: string; about: string | null };

/** A job failed; `about` says what it was about, when the thread knows. */
export class JobError extends Error {
    constructor(
        message: string,
        readonly about: string | null = null,
    ) {
        super(message);
    }
}

interface Waiting<Job, Result> extends Asked<Job> {
    resolve: (result: Result) => void;
    reject: (error: Error) => void;
}

export class Thread<Job, Result> {
    private worker: Worker | null = null;
    private readonly waiting: Waiting<Job, Result>[] = [];
    private doing: Waiting<Job, Result> | null = null;
    private idle: ReturnType<typeof setTimeout> | null = null;
    private nextId = 0;
    private closed = false;

    /** `script` calls `serveJobs`; built or source. */
    constructor(private readonly script: URL) {}

    /** Does a job after those asked for before it, or `next`. */
    ask(job: Job, when: "last" | "next" = "last"): Promise<Result> {
        if (this.closed) return Promise.reject(new Error("Drive is closing."));
        return new Promise((resolve, reject) => {
            this.waiting[when === "last" ? "push" : "unshift"]({ id: this.nextId++, job, resolve, reject });
            this.next();
        });
    }

    /** Ends the thread for good; what waited is refused. */
    async close(): Promise<void> {
        this.closed = true;
        const stopped = new Error("Drive is closing.");
        this.doing?.reject(stopped);
        for (const { reject } of this.waiting.splice(0)) reject(stopped);
        this.doing = null;
        await this.end();
    }

    private next(): void {
        if (this.doing) return;
        if (this.idle) clearTimeout(this.idle);
        this.idle = null;
        const next = this.waiting.shift();
        if (!next) {
            this.idle = setTimeout(() => void this.end(), IDLE_MS);
            this.idle.unref?.();
            return;
        }
        this.doing = next;
        (this.worker ??= this.start()).postMessage({ id: next.id, job: next.job } satisfies Asked<Job>);
    }

    private start(): Worker {
        const worker = new Worker(this.script);
        worker.unref();
        worker.on("message", (answer: Answer<Result>) => {
            if (this.worker !== worker || answer.id !== this.doing?.id) return;
            if ("result" in answer) this.finish((one) => one.resolve(answer.result));
            else this.failed(new JobError(answer.error, answer.about));
        });
        worker.on("error", (err) => {
            if (this.worker === worker) this.failed(err instanceof Error ? err : new Error(String(err)));
        });
        worker.on("exit", (code) => {
            if (this.worker === worker) this.failed(new Error(`Drive's thread ended with code ${code}.`));
        });
        return worker;
    }

    private finish(answer: (one: Waiting<Job, Result>) => void): void {
        const done = this.doing;
        this.doing = null;
        if (done) answer(done);
        this.next();
    }

    private failed(error: Error): void {
        void this.end();
        this.finish((one) => one.reject(error));
    }

    private async end(): Promise<void> {
        if (this.idle) clearTimeout(this.idle);
        this.idle = null;
        const worker = this.worker;
        this.worker = null;
        await worker?.terminate();
    }
}

/** What a thread's script does with each job; the bytes it answers with are handed over, not copied. */
export function serveJobs<Job, Result extends { buffer: ArrayBuffer }>(work: (job: Job) => Promise<Result>): void {
    const port = parentPort;
    if (!port) throw new Error("This works for Drive's service, which starts it.");
    port.on("message", async ({ id, job }: Asked<Job>) => {
        try {
            const result = await work(job);
            port.postMessage({ id, result } satisfies Answer<Result>, [result.buffer]);
        } catch (err) {
            // the service hears why
            port.postMessage({ id, error: err instanceof Error ? err.message : String(err), about: err instanceof JobError ? err.about : null } satisfies Answer<Result>);
        }
    });
}
