// One bot's session, built the way the service builds it, with a host that
// records what the session told the service: every trigger it fired and a
// wait on any state it reports. Its Discord client is the production one,
// pointed at the loopback Discord through the panel's discord endpoint.
import { afterAll, beforeAll } from "bun:test";
import { DiscordSession } from "../../src/discordSession";
import { TEST_TRUSTED_ORIGINS_ENV } from "@mileniumhq/paperapi/net";
import { startFakeDiscord, type FakeDiscord } from "./discord";
import { setEndpoint } from "./daemon";

const WAIT_MS = 20_000;
// every session this file started; stopped before its loopback Discord goes
const sessions: DiscordSession[] = [];

/** A loopback Discord for this file, and the panel's discord endpoint pointed at it. */
export function useFakeDiscord(): () => FakeDiscord {
    let discord: FakeDiscord | null = null;
    let trusted: string | undefined;
    beforeAll(async () => {
        discord = startFakeDiscord();
        await setEndpoint("discord", discord.api);
        trusted = process.env[TEST_TRUSTED_ORIGINS_ENV];
        // its files and pictures are fetched as public ones would be
        process.env[TEST_TRUSTED_ORIGINS_ENV] = new URL(discord.api).origin;
    });
    afterAll(async () => {
        for (const session of sessions.splice(0)) await session.stop();
        if (trusted === undefined) delete process.env[TEST_TRUSTED_ORIGINS_ENV];
        else process.env[TEST_TRUSTED_ORIGINS_ENV] = trusted;
        await setEndpoint("discord", null);
        discord?.stop();
    });
    return () => {
        if (!discord) throw new Error("the loopback Discord starts in beforeAll");
        return discord;
    };
}

export interface RecordedSession {
    session: DiscordSession;
    triggers: { trigger: string; output: any }[];
    /** what the session told the service went wrong with no button waiting */
    problems: string[];
    /** resolves once `accept` holds, checked now and whenever the session fires a trigger or reports a change */
    until(accept: () => boolean, what: string): Promise<void>;
}

export function recordedSession(id: string): RecordedSession {
    const triggers: RecordedSession["triggers"] = [];
    const problems: string[] = [];
    const waiters = new Set<() => void>();
    const wake = () => {
        for (const waiter of [...waiters]) waiter();
    };
    const session = new DiscordSession(id, {
        emit(trigger, output) {
            triggers.push({ trigger, output });
            wake();
        },
        // what the bot heard reaches its triggers too (on-message), which this records
        heard: () => {},
        changed: wake,
        problem(text) {
            problems.push(text);
            wake();
        },
    });
    sessions.push(session);
    return {
        session,
        triggers,
        problems,
        until: (accept, what) =>
            new Promise((resolve, reject) => {
                const check = () => {
                    if (!accept()) return;
                    waiters.delete(check);
                    clearTimeout(timer);
                    resolve();
                };
                const timer = setTimeout(() => {
                    waiters.delete(check);
                    reject(new Error(`Timed out waiting for ${what}; the session is ${JSON.stringify(session.status())}, triggers ${JSON.stringify(triggers.map((t) => t.trigger))}`));
                }, WAIT_MS);
                waiters.add(check);
                check();
            }),
    };
}
