// A block's secret: a service gives its text to this computer's daemon,
// which keeps it in memory and answers with a BlockSecret, a small handle
// that travels as any value does. Only the panels a block call hands it to
// may read the text back, so a flow, a run's log and an agent only ever see
// the handle.
import { MAX_BLOCK_SECRET_RELEASE, type BlockSecret } from "./blocksSchema";
import { getTransport } from "./ipc";

/** Gives a secret to blocks: this computer's daemon keeps its text for as long as a flow holds it, or a day. */
export async function blockSecret(value: string): Promise<BlockSecret> {
    if (typeof value !== "string" || !value) throw new Error("A secret needs its text");
    const transport = getTransport();
    await transport.ensureConnected();
    const { secret, computer } = await transport.call("blocks:secret-keep", { value });
    return { secret, computer };
}

/**
 * The text of a secret a block was given. An input typed "secret" may hold
 * the text itself, as an agent or a script gives it, which is answered as it
 * is.
 */
export async function readBlockSecret(secret: BlockSecret | string): Promise<string> {
    if (typeof secret === "string") return secret;
    const transport = getTransport();
    await transport.ensureConnected();
    const { value } = await transport.call("blocks:secret-read", { secret: { secret: secret.secret, computer: secret.computer } });
    return value;
}

/** Lets go of secrets the caller is done with: each computer's daemon forgets those it keeps now, instead of in a day. */
export async function releaseBlockSecrets(secrets: readonly BlockSecret[]): Promise<void> {
    if (secrets.length === 0) return;
    const transport = getTransport();
    await transport.ensureConnected();
    for (let at = 0; at < secrets.length; at += MAX_BLOCK_SECRET_RELEASE) {
        await transport.call("blocks:secret-release", { secrets: secrets.slice(at, at + MAX_BLOCK_SECRET_RELEASE).map(({ secret, computer }) => ({ secret, computer })) });
    }
}
