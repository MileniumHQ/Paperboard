import { SerialQueue } from "@mileniumhq/paperapi";

const queues = new Map<string, SerialQueue>();

/** Runs a read-modify-write of one file after the last one is done, so two at once never drop either's change. */
export function serial<T>(file: string, work: () => Promise<T>): Promise<T> {
    let queue = queues.get(file);
    if (!queue) queues.set(file, (queue = new SerialQueue()));
    return queue.run(work);
}
